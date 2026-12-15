import { buildApp } from "./app.js";
import { SupabaseAuthVerifier } from "./auth.js";
import { prisma } from "./db.js";
import { env } from "./env.js";
import { SupabaseStorage } from "./storage.js";
import type { LLM } from "./types.js";

const auth = new SupabaseAuthVerifier(env);
const storage = new SupabaseStorage({
  url: env.SUPABASE_URL,
  secretKey: env.SUPABASE_SECRET_KEY,
  bucket: env.SUPABASE_BUCKET,
});
// Real LLM implementation replaces this in Task 5.
const llm: LLM = {};

const app = await buildApp({ prisma, auth, storage, llm });

const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
