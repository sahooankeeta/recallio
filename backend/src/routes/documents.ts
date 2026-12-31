// Documents: the backend creates the row and picks the storage path; the browser then
// uploads the PDF straight to Supabase Storage (tus, authorised by the user's own JWT and
// the "users upload own pdfs" storage policy, which only allows <uid>/... paths).
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { requireUser } from "../auth.js";
import { env } from "../env.js";
import { runEmbedding } from "../rag/embedJob.js";
import { runProcessing } from "../rag/processJob.js";
import { loadingCount, planBatches, type QuizQuestion, toPublic } from "../rag/quiz.js";
import { continueQuizJob, runQuizJob } from "../rag/quizJob.js";
import type { Document, PrismaClient } from "../generated/prisma/client.js";

/** An error the app's error handler turns into `{detail}` with this status. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export type DocumentOut = {
  id: string;
  name: string;
  size_bytes: number;
  pages: number | null;
  pages_read: number;
  status: string;
  error: string | null;
  created_at: string;
  quiz_status: string;
  question_count: number;
  embed_status: string;
  chunks_total: number;
  chunks_embedded: number;
};

export function toDocumentOut(doc: Document): DocumentOut {
  return {
    id: doc.id,
    name: doc.name,
    size_bytes: doc.sizeBytes,
    pages: doc.pages,
    pages_read: doc.pagesRead,
    status: doc.status,
    error: doc.error,
    created_at: doc.createdAt.toISOString(),
    quiz_status: doc.quizStatus,
    question_count: Array.isArray(doc.quizQuestions) ? doc.quizQuestions.length : 0,
    embed_status: doc.embedStatus,
    chunks_total: doc.chunksTotal,
    chunks_embedded: doc.chunksEmbedded,
  };
}

export type QuizOut = {
  status: string;
  topic: string | null;
  /** How many questions were asked for; `questions` may still be growing towards it. */
  expected: number;
  error: string | null;
  questions: ReturnType<typeof toPublic>[];
  /** Position of the newest batch's first question; opening it is the cue for /quiz/next. */
  batch_start: number;
  /** How many questions are being generated right now. */
  loading: number;
};

export function toQuizOut(doc: Document): QuizOut {
  const expected = doc.quizExpected ?? 0;
  const questions = (doc.quizQuestions as QuizQuestion[]).map(toPublic);
  const sizes = planBatches(expected, env.QUIZ_FIRST_BATCH, env.QUIZ_BATCH_SIZE);
  return {
    status: doc.quizStatus,
    topic: doc.quizTopic,
    expected,
    error: doc.quizError,
    questions,
    batch_start: doc.quizBatchStart,
    loading: loadingCount(doc.quizStatus, sizes, doc.quizBatchesDone, expected, questions.length),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The user's document, or a 404 HttpError (missing, someone else's, or not a UUID). */
export async function getOwnedDocument(prisma: PrismaClient, userId: string, id: string): Promise<Document> {
  const doc = UUID_RE.test(id) ? await prisma.document.findFirst({ where: { id, userId } }) : null;
  if (!doc) throw new HttpError(404, "Document not found");
  return doc;
}

const QuizBody = z.object({
  count: z.number().int().min(1).max(20).default(env.QUIZ_DEFAULT_COUNT),
  topic: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((t) => t || null),
});

/** `have`: how many questions the browser has, so a late or repeated request does nothing. */
const NextBody = z.object({ have: z.number().int().min(0) });

const UploadUrlBody = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((n) => n.toLowerCase().endsWith(".pdf"), "Only PDF files are supported"),
  size: z
    .number()
    .int()
    .positive()
    .max(env.MAX_UPLOAD_BYTES, `File is too large (max ${Math.floor(env.MAX_UPLOAD_BYTES / 1048576)} MB)`),
  fingerprint: z.string().min(1).max(512),
});

function parseOr422<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const detail = result.error.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
  throw new HttpError(422, detail);
}

const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export const documentsRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { prisma, storage } = deps;
  app.addHook("preHandler", requireUser(deps.auth));

  app.post("/documents/upload-url", async (req) => {
    const body = parseOr422(UploadUrlBody, req.body);
    const userId = req.user.id;

    // Re-picking the same file (refresh, failed upload) keeps the same path so tus resumes.
    const existing = await prisma.document.findFirst({
      where: { userId, fingerprint: body.fingerprint, status: "pending_upload" },
      orderBy: { createdAt: "desc" },
    });
    if (existing) return { document_id: existing.id, path: existing.storagePath, bucket: env.SUPABASE_BUCKET };

    const id = randomUUID();
    const doc = await prisma.document.create({
      data: {
        id,
        userId,
        name: body.name,
        fingerprint: body.fingerprint,
        storagePath: `${userId}/${id}.pdf`,
        sizeBytes: body.size,
      },
    });
    return { document_id: doc.id, path: doc.storagePath, bucket: env.SUPABASE_BUCKET };
  });

  app.get("/documents", async (req) => {
    const userId = req.user.id;
    const stale = await prisma.document.findMany({
      where: { userId, status: "pending_upload", createdAt: { lt: new Date(Date.now() - PENDING_TTL_MS) } },
      select: { id: true, storagePath: true },
    });
    for (const doc of stale) {
      // Usually there is no object (or only a partial tus upload); ignore storage errors.
      await storage.delete(doc.storagePath).catch((err) => req.log.warn({ err }, "stale upload delete failed"));
    }
    if (stale.length) {
      // Only the ids whose storage delete was attempted, and only if still pending: a document
      // that moved on (e.g. to processing) since the findMany above must survive.
      await prisma.document.deleteMany({
        where: { userId, status: "pending_upload", id: { in: stale.map((d) => d.id) } },
      });
    }
    const docs = await prisma.document.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
    return docs.map(toDocumentOut);
  });

  app.get<{ Params: { id: string } }>("/documents/:id", async (req) => {
    return toDocumentOut(await getOwnedDocument(prisma, req.user.id, req.params.id));
  });

  app.get<{ Params: { id: string } }>("/documents/:id/file-url", async (req) => {
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    if (doc.status !== "processing" && doc.status !== "ready") {
      throw new HttpError(409, "The file isn't available until the upload has finished");
    }
    return { url: await storage.signedDownloadUrl(doc.storagePath) };
  });

  app.post<{ Params: { id: string } }>("/documents/:id/process", async (req, reply) => {
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    const fresh = { status: "processing", error: null, pages: null, pagesRead: 0 };
    // Atomic claim, so two concurrent requests can't both start a job.
    const claimed = await prisma.document.updateMany({
      where: { id: doc.id, userId: req.user.id, status: { in: ["pending_upload", "failed"] } },
      data: fresh,
    });
    if (claimed.count === 0) throw new HttpError(409, "This document is already processing or ready");
    // runProcessing never throws, so the un-awaited promise can't cause an unhandled rejection.
    const job = runProcessing(doc.id, deps);
    deps.runJob?.(job);
    // Answer with the claimed state; the job may already have moved the row on.
    return reply.code(202).send(toDocumentOut({ ...doc, ...fresh }));
  });

  app.post<{ Params: { id: string } }>("/documents/:id/embed", async (req, reply) => {
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    // Atomic claim, so two concurrent requests can't both start a job.
    const claimed = await prisma.document.updateMany({
      where: { id: doc.id, userId: req.user.id, status: "ready", embedStatus: "failed" },
      data: { embedStatus: "running" },
    });
    if (claimed.count === 0) throw new HttpError(409, "This document doesn't need indexing");
    // runEmbedding never throws, so the un-awaited promise can't cause an unhandled rejection.
    const job = runEmbedding(doc.id, deps);
    deps.runJob?.(job);
    return reply.code(202).send(toDocumentOut({ ...doc, embedStatus: "running" }));
  });

  app.post<{ Params: { id: string } }>("/documents/:id/quiz", async (req, reply) => {
    const { count, topic } = parseOr422(QuizBody, req.body ?? {});
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    if (doc.status !== "ready") throw new HttpError(409, "Document isn't ready yet");
    // Only a topic quiz searches the embeddings; a whole-document quiz just reads the text.
    if (topic && doc.embedStatus !== "ready") {
      throw new HttpError(409, "Still indexing this document. Try again shortly.");
    }

    const fresh = {
      quizStatus: "generating",
      quizTopic: topic,
      quizExpected: count,
      quizQuestions: [],
      quizError: null,
      quizBatchesDone: 0,
      quizBatchStart: 0,
    };
    // Atomic claim, so two concurrent requests can't both start a job.
    const claimed = await prisma.document.updateMany({
      where: { id: doc.id, userId: req.user.id, status: "ready", quizStatus: { not: "generating" } },
      data: fresh,
    });
    if (claimed.count === 0) throw new HttpError(409, "A quiz is already being generated");
    // runQuizJob never throws, so the un-awaited promise can't cause an unhandled rejection.
    const job = runQuizJob(doc.id, count, topic, deps);
    deps.runJob?.(job);
    return reply.code(202).send(toQuizOut({ ...doc, ...fresh }));
  });

  app.post<{ Params: { id: string } }>("/documents/:id/quiz/next", async (req, reply) => {
    const { have } = parseOr422(NextBody, req.body ?? {});
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    if (have !== (doc.quizQuestions as unknown[]).length) return toQuizOut(doc);
    // Atomic claim of this exact pause, so two requests can't both start a batch.
    const claimed = await prisma.document.updateMany({
      where: { id: doc.id, userId: req.user.id, quizStatus: "paused", quizBatchesDone: doc.quizBatchesDone },
      data: { quizStatus: "generating" },
    });
    if (claimed.count === 0) return toQuizOut(await getOwnedDocument(prisma, req.user.id, doc.id));
    // continueQuizJob never throws, so the un-awaited promise can't cause an unhandled rejection.
    const job = continueQuizJob(doc.id, deps);
    deps.runJob?.(job);
    return reply.code(202).send(toQuizOut({ ...doc, quizStatus: "generating" }));
  });

  app.get<{ Params: { id: string } }>("/documents/:id/quiz", async (req) => {
    return toQuizOut(await getOwnedDocument(prisma, req.user.id, req.params.id));
  });

  app.delete<{ Params: { id: string } }>("/documents/:id", async (req, reply) => {
    const doc = await getOwnedDocument(prisma, req.user.id, req.params.id);
    await storage.delete(doc.storagePath);
    await prisma.document.deleteMany({ where: { id: doc.id, userId: req.user.id } }); // chunks cascade
    return reply.code(204).send();
  });
};
