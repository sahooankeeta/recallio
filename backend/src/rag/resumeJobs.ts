import type { AppDeps } from "../app.js";
import type { Document, PrismaClient } from "../generated/prisma/client.js";
import { runEmbedding } from "./embedJob.js";
import { runProcessing } from "./processJob.js";
import { continueQuizJob } from "./quizJob.js";

type Interrupted = Pick<Document, "id" | "status" | "embedStatus" | "quizStatus">;

/**
 * Documents whose background job was cut off when the server last stopped. Jobs live in the
 * server's memory, so call this before accepting requests: anything still marked as running
 * then has no job behind it. Assumes a single server; with several, one starting up would
 * also pick up jobs the others are still running.
 */
export async function findInterrupted(prisma: PrismaClient): Promise<Interrupted[]> {
  return prisma.document.findMany({
    where: {
      OR: [
        { status: "processing" },
        { status: "ready", embedStatus: "running" },
        { status: "ready", quizStatus: "generating" },
      ],
    },
    select: { id: true, status: true, embedStatus: true, quizStatus: true },
  });
}

/** Carries on from what each job had saved. Never throws, like the jobs themselves. */
export async function resumeJobs(docs: Interrupted[], deps: AppDeps): Promise<void> {
  await Promise.all(
    docs.flatMap((doc) => {
      if (doc.status === "processing") return [runProcessing(doc.id, deps)]; // embeds too
      return [
        ...(doc.embedStatus === "running" ? [runEmbedding(doc.id, deps)] : []),
        ...(doc.quizStatus === "generating" ? [continueQuizJob(doc.id, deps)] : []),
      ];
    }),
  );
}
