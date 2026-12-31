import { describe, expect, it } from "vitest";
// Imports the side-effect-free module so this test does not need backend/.env.
import { parseEnv } from "../src/env-schema.js";

const required = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  DIRECT_URL: "postgresql://u:p@localhost:5432/db",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_x",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  GEMINI_API_KEY: "key",
  GEMINI_MODEL: "gemini-model",
};

describe("parseEnv", () => {
  it("applies defaults for optional variables", () => {
    const env = parseEnv({ ...required });
    expect(env.PORT).toBe(8000);
    expect(env.QUIZ_DEFAULT_COUNT).toBe(10);
    expect(env.QUIZ_FIRST_BATCH).toBe(3);
    expect(env.QUIZ_BATCH_SIZE).toBe(5);
    expect(env.QUIZ_DEDUP_THRESHOLD).toBe(0.9);
    expect(env.MAX_UPLOAD_BYTES).toBe(20971520);
    expect(env.QUIZ_MAX_CHARS_PER_CALL).toBe(60000);
    expect(env.EMBED_DIM).toBe(768);
    expect(env.RETRIEVAL_TOP_K).toBe(8);
    expect(env.GEMINI_RPM).toBe(10);
    expect(env.SUPABASE_BUCKET).toBe("recallio");
    expect(env.GEMINI_EMBED_MODEL).toBe("gemini-embedding-001");
    expect(env.CORS_ORIGINS).toEqual(["http://localhost:5173"]);
    expect(env.GEMINI_FALLBACK_MODELS).toEqual([]);
  });

  it("treats an empty GEMINI_FALLBACK_MODELS as an empty list", () => {
    expect(parseEnv({ ...required, GEMINI_FALLBACK_MODELS: "" }).GEMINI_FALLBACK_MODELS).toEqual([]);
  });

  it("splits comma-separated lists and trims entries", () => {
    const env = parseEnv({
      ...required,
      GEMINI_FALLBACK_MODELS: "a, b",
      CORS_ORIGINS: "http://a.test, http://b.test",
    });
    expect(env.GEMINI_FALLBACK_MODELS).toEqual(["a", "b"]);
    expect(env.CORS_ORIGINS).toEqual(["http://a.test", "http://b.test"]);
  });

  it("coerces numbers from strings", () => {
    const env = parseEnv({ ...required, PORT: "9001", QUIZ_DEDUP_THRESHOLD: "0.75" });
    expect(env.PORT).toBe(9001);
    expect(env.QUIZ_DEDUP_THRESHOLD).toBe(0.75);
  });

  it("throws an error naming a missing required variable", () => {
    const { DATABASE_URL: _omit, ...rest } = required;
    expect(() => parseEnv(rest)).toThrow(/DATABASE_URL/);
  });

  it("throws an error naming an invalid number", () => {
    expect(() => parseEnv({ ...required, PORT: "abc" })).toThrow(/PORT/);
  });
});
