import type { AppDeps } from "../app.js";
import { LLMError } from "../llm.js";
import { findUnembedded, saveEmbeddings } from "./vectors.js";

/** A quarter of the chunks, so progress moves in about four steps; at least 10, at most 100. */
export function embedBatchSize(total: number): number {
  return Math.min(100, Math.max(10, Math.ceil(total / 4)));
}

// Gemini's free tier embeds 100 texts a minute, so a long PDF has to wait for the next minute.
const LIMIT_WAIT_MS = 60_000;
const MAX_WAITS = 3;

/**
 * Embeds the document's chunks that have no vector yet, saving progress after every batch.
 * Only touches embedStatus and chunksEmbedded, so a failure never affects the text or the
 * quiz. Waits out temporary limits, a few times per batch. Never throws: failures set embedStatus=failed and keep the finished batches.
 */
export async function runEmbedding(documentId: string, deps: AppDeps, waitMs = LIMIT_WAIT_MS): Promise<void> {
  const { prisma, llm } = deps;
  const embed = async (texts: string[]): Promise<number[][]> => {
    for (let waits = 0; ; waits++) {
      try {
        return await llm.embed(texts, "document");
      } catch (err) {
        if (!(err instanceof LLMError && err.temporary) || waits === MAX_WAITS) throw err;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  };
  try {
    const { chunksTotal } = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    const pending = await findUnembedded(prisma, documentId);
    const size = embedBatchSize(chunksTotal);
    let done = chunksTotal - pending.length;
    for (let i = 0; i < pending.length; i += size) {
      const batch = pending.slice(i, i + size);
      const vectors = await embed(batch.map((c) => c.text));
      await saveEmbeddings(
        prisma,
        batch.map((c, j) => ({ id: c.id, embedding: vectors[j] as number[] })),
      );
      done += batch.length;
      await prisma.document.update({ where: { id: documentId }, data: { chunksEmbedded: done } });
    }
    await prisma.document.update({ where: { id: documentId }, data: { embedStatus: "ready", chunksEmbedded: done } });
  } catch (err) {
    console.error(`embedding failed for document ${documentId}:`, err);
    try {
      await prisma.document.update({ where: { id: documentId }, data: { embedStatus: "failed" } });
    } catch (updateErr) {
      console.error(`could not mark embedding for document ${documentId} failed:`, updateErr);
    }
  }
}
