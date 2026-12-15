import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { env } from "./env.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import type { AuthVerifier, LLM, Storage } from "./types.js";

export type AppDeps = {
  prisma: PrismaClient;
  auth: AuthVerifier;
  storage: Storage;
  llm: LLM;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  void deps; // used by the routes added in later tasks
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" && !process.env.VITEST });

  await app.register(cors, {
    origin: env.CORS_ORIGINS,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
  });

  app.get("/", async (_req, reply) => reply.type("text/plain").send("Hello World"));

  return app;
}
