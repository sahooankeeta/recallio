import type { FastifyInstance } from "fastify";
import { type AppDeps, buildApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { FakeAuth, FakeLLM, FakeStorage } from "./fakes.js";

/** Builds the app with the real Prisma client and fake auth/storage/LLM (overridable). */
export async function testApp(overrides: Partial<AppDeps> = {}): Promise<{
  app: FastifyInstance;
  auth: FakeAuth;
  storage: FakeStorage;
  llm: FakeLLM;
}> {
  const auth = new FakeAuth();
  const storage = new FakeStorage();
  const llm = new FakeLLM();
  const app = await buildApp({ prisma, auth, storage, llm, ...overrides });
  return { app, auth, storage, llm };
}
