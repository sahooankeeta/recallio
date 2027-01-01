// Side-effect-free config schema; src/env.ts applies it to process.env at import.
import { z } from "zod";

const required = z.string().trim().min(1, "is required");

/** Comma-separated list -> trimmed, non-empty entries ("" -> []). */
const csv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((s) =>
      s
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    );

const int = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const schema = z.object({
  PORT: int(8000),
  CORS_ORIGINS: csv("http://localhost:5173"),
  STATIC_DIR: z.string().trim().min(1).optional(),

  DATABASE_URL: required,
  DIRECT_URL: required,

  SUPABASE_URL: z.url(),
  SUPABASE_SECRET_KEY: required,
  SUPABASE_PUBLISHABLE_KEY: required,
  SUPABASE_BUCKET: z.string().trim().min(1).default("recallio"),

  GEMINI_API_KEY: required,
  GEMINI_MODEL: required,
  GEMINI_FALLBACK_MODELS: csv(""),
  GEMINI_EMBED_MODEL: z.string().trim().min(1).default("gemini-embedding-001"),
  EMBED_DIM: int(768),
  GEMINI_RPM: int(10),

  QUIZ_DEFAULT_COUNT: int(10),
  QUIZ_FIRST_BATCH: int(3),
  QUIZ_BATCH_SIZE: int(5),
  QUIZ_DEDUP_THRESHOLD: z.coerce.number().min(0).max(1).default(0.9),
  QUIZ_MAX_CHARS_PER_CALL: int(60000),

  MAX_UPLOAD_BYTES: int(20971520),
  RETRIEVAL_TOP_K: int(8),
});

export type Env = z.infer<typeof schema>;

/**
 * Parse configuration from a source like process.env. Empty strings count as unset,
 * so `FOO=` in .env falls back to the default (or fails if FOO is required).
 * Throws an Error naming every invalid/missing variable; values are never included.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ""),
  );
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.join(".");
      return cleaned[name] === undefined ? `${name}: missing` : `${name}: ${issue.message}`;
    });
    throw new Error(`Invalid environment configuration:\n  ${problems.join("\n  ")}`);
  }
  return result.data;
}
