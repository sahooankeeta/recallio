import { buildApp } from "./app.js";
import { SupabaseAuthVerifier } from "./auth.js";
import { prisma } from "./db.js";
import { env } from "./env.js";
import { createLLM } from "./llm.js";
import { findInterrupted, resumeJobs } from "./rag/resumeJobs.js";
import { SupabaseStorage } from "./storage.js";

const auth = new SupabaseAuthVerifier(env);
const storage = new SupabaseStorage({
  url: env.SUPABASE_URL,
  secretKey: env.SUPABASE_SECRET_KEY,
  bucket: env.SUPABASE_BUCKET,
});
const llm = createLLM();

const deps = { prisma, auth, storage, llm, staticDir: env.STATIC_DIR };
const app = await buildApp(deps);

const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// Looked up before listening, so jobs started by new requests aren't mistaken for interrupted ones.
const interrupted = await findInterrupted(prisma);
await app.listen({ port: env.PORT, host: "0.0.0.0" });

if (interrupted.length > 0) app.log.info(`resuming ${interrupted.length} interrupted document(s)`);
void resumeJobs(interrupted, deps);
