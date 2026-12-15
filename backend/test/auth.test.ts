import { createContextClient } from "@supabase/server/core";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SupabaseAuthVerifier } from "../src/auth.js";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import { type FakeAuth } from "./fakes.js";
import { createTestUser, supabaseAdmin, testApp } from "./helpers.js";

describe("GET /auth/me", () => {
  let app: FastifyInstance;
  let auth: FakeAuth;
  beforeAll(async () => {
    ({ app, auth } = await testApp());
  });
  afterAll(async () => {
    await app.close();
  });

  it("/auth/me with a FakeAuth token returns the user", async () => {
    const user = { id: "0b8e5f7c-1a2b-4c3d-8e9f-0123456789ab", email: "me@recallio.test" };
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${auth.tokenFor(user)}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(user);
  });

  it("/auth/me without token is 401 with WWW-Authenticate", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/me" });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe("Bearer");
    expect(res.json()).toEqual({ detail: "Not authenticated" });
  });

  it.each(["Token x", "Bearer ", "Bearer", "Bearer not-a-known-token"])(
    'malformed or unknown header ("%s") is 401',
    async (header) => {
      const res = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: header } });
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toBe("Bearer");
      expect(res.json()).toEqual({ detail: "Not authenticated" });
    },
  );
});

describe("SupabaseAuthVerifier", () => {
  const verifier = new SupabaseAuthVerifier(env);
  let accessToken: string;
  let created: { id: string; email: string };

  // The only real sign-in in the suite (Supabase Auth rate limits).
  beforeAll(async () => {
    const user = await createTestUser();
    created = { id: user.id, email: user.email };
    const client = createContextClient({
      env: { url: env.SUPABASE_URL, publishableKeys: { default: env.SUPABASE_PUBLISHABLE_KEY } },
    });
    const { data, error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error || !data.session) throw new Error(`sign-in failed: ${error?.message ?? "no session"}`);
    accessToken = data.session.access_token;
  });

  it("accepts a real access token", async () => {
    expect(await verifier.verify(accessToken)).toEqual(created);
  });

  it("rejects garbage and a tampered token", async () => {
    expect(await verifier.verify("")).toBeNull();
    expect(await verifier.verify("garbage")).toBeNull();
    expect(await verifier.verify("a.b.c")).toBeNull();
    expect(await verifier.verify(env.SUPABASE_PUBLISHABLE_KEY)).toBeNull();

    const [header, payload, signature] = accessToken.split(".") as [string, string, string];
    // Flip a character in the middle of the signature (the last char may only carry padding bits).
    const i = Math.floor(signature.length / 2);
    const flipped = signature[i] === "A" ? "B" : "A";
    const tampered = `${header}.${payload}.${signature.slice(0, i)}${flipped}${signature.slice(i + 1)}`;
    expect(tampered).not.toBe(accessToken);
    expect(await verifier.verify(tampered)).toBeNull();
  });

  it("rejects a valid token from a different issuer", async () => {
    const foreign = new SupabaseAuthVerifier(env, { issuer: "https://other.supabase.co/auth/v1" });
    expect(await foreign.verify(accessToken)).toBeNull();
  });
});

describe("auth.users cascade", () => {
  it("deleting the auth user cascades its documents", async () => {
    const user = await createTestUser();
    const doc = await prisma.document.create({
      data: {
        userId: user.id,
        name: "cascade.pdf",
        fingerprint: "cascade-test",
        storagePath: `${user.id}/cascade.pdf`,
        sizeBytes: 1,
      },
    });
    expect(await prisma.document.count({ where: { id: doc.id } })).toBe(1);

    const { error } = await supabaseAdmin.auth.admin.deleteUser(user.id);
    expect(error).toBeNull();

    expect(await prisma.document.count({ where: { id: doc.id } })).toBe(0);
  });
});
