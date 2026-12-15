import { buildApp } from "./app.js";
import { SupabaseAuthVerifier } from "./auth.js";
import { prisma } from "./db.js";
import { env } from "./env.js";
import type { LLM, Storage } from "./types.js";

const auth = new SupabaseAuthVerifier(env);
// Real storage/LLM implementations replace these in Tasks 3 and 5.
const storage: Storage = {};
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
