import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { type AuthVerifier, requireUser } from "./auth.js";
import { env } from "./env.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { documentsRoutes, HttpError } from "./routes/documents.js";
import type { Storage } from "./storage.js";
import type { LLM } from "./llm.js";

export type AppDeps = {
  prisma: PrismaClient;
  auth: AuthVerifier;
  storage: Storage;
  llm: LLM;
  /** Receives the background processing promise (tests await it). Default: fire and forget. */
  runJob?: (p: Promise<void>) => void;
  /** Absolute path of the built frontend to serve at "/". Unset in development, where Vite serves it. */
  staticDir?: string;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" && !process.env.VITEST });

  // One error shape everywhere, so the frontend has a single format: {detail: string}.
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ detail: "Not found" }));
  app.setErrorHandler((err: { statusCode?: number; message?: string }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status >= 500) req.log.error(err);
    // An HttpError's message is written for the user; any other server error stays private.
    const hide = status >= 500 && !(err instanceof HttpError);
    return reply.code(status).send({ detail: hide ? "Internal server error" : (err.message ?? "Error") });
  });

  await app.register(cors, {
    origin: env.CORS_ORIGINS,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
  });

  if (deps.staticDir) {
    // One route per file (wildcard: false), so unknown paths still get the JSON 404 above.
    await app.register(fastifyStatic, { root: deps.staticDir, wildcard: false });
  } else {
    app.get("/", async (_req, reply) => reply.type("text/plain").send("Hello World"));
  }

  const authed = { preHandler: requireUser(deps.auth) };

  app.get("/auth/me", authed, async (req) => ({ id: req.user.id, email: req.user.email }));
  app.get("/health", async () => ({ status: "ok" }));

  await app.register(documentsRoutes, deps);

  return app;
}
