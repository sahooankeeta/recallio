import { randomBytes, randomUUID } from "node:crypto";
import { createAdminClient } from "@supabase/server/core";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach } from "vitest";
import { type AppDeps, buildApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { FakeAuth, FakeLLM, FakeStorage } from "./fakes.js";

/** Every test user's email ends with this, so cleanup can find them. */
export const TEST_EMAIL_DOMAIN = "@recallio.test";

/** Supabase admin client (secret key). Test-only; bypasses RLS. */
export const supabaseAdmin = createAdminClient({
  env: { url: env.SUPABASE_URL, secretKeys: { default: env.SUPABASE_SECRET_KEY } },
});

// One FakeAuth shared by testApp() and createTestUser(), so a test user's token works
// against any app built in the same test file.
const sharedAuth = new FakeAuth();

/** Builds the app with the real Prisma client and fake auth/storage/LLM (overridable). */
export async function testApp(overrides: Partial<AppDeps> = {}): Promise<{
  app: FastifyInstance;
  auth: FakeAuth;
  storage: FakeStorage;
  llm: FakeLLM;
}> {
  const auth = sharedAuth;
  const storage = new FakeStorage();
  const llm = new FakeLLM();
  const app = await buildApp({ prisma, auth, storage, llm, ...overrides });
  return { app, auth, storage, llm };
}

export type TestUser = { id: string; email: string; password: string; token: string };

/**
 * Creates a real, pre-confirmed Supabase Auth user (documents.user_id references
 * auth.users). `token` is a FakeAuth token for it; sign in with `password` for a real one.
 */
export async function createTestUser(): Promise<TestUser> {
  const email = `test-${randomUUID()}${TEST_EMAIL_DOMAIN}`;
  // Random, plus one of each class the project's password policy requires.
  const password = `${randomBytes(18).toString("base64url")}aA1!`;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createTestUser failed: ${error?.message ?? "no user"}`);
  const id = data.user.id;
  return { id, email, password, token: sharedAuth.tokenFor({ id, email }) };
}

/** Deletes every auth user whose email ends with @recallio.test (cascades their documents). */
export async function cleanupTestUsers(): Promise<void> {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`cleanupTestUsers: listUsers failed: ${error.message}`);
    for (const u of data.users) if (u.email?.endsWith(TEST_EMAIL_DOMAIN)) ids.push(u.id);
    if (data.users.length < 1000) break;
  }
  for (const id of ids) {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (error) throw new Error(`cleanupTestUsers: deleteUser failed: ${error.message}`);
  }
}

afterEach(async () => {
  await cleanupTestUsers();
});

afterAll(async () => {
  await prisma.$disconnect();
});
