import type { AppDeps } from "../app.js";
import { chunkPages } from "./chunking.js";
import { runEmbedding } from "./embedJob.js";
import { ExtractError, extractPages } from "./extract.js";
import { insertChunks } from "./vectors.js";

const BLANK_MESSAGE = "No text found — scanned PDFs aren't supported yet";

class BlankPdfError extends Error {}

function userMessage(err: unknown): string {
  if (err instanceof BlankPdfError) return BLANK_MESSAGE;
  if (err instanceof ExtractError) return "Could not read this PDF";
  return "Processing failed";
}

/**
 * Extract, chunk and store a document's text, which makes it ready for a quiz, then embed it.
 * Never throws: failures before the text is stored set status=failed; embedding failures
 * only set embedStatus.
 */
export async function runProcessing(documentId: string, deps: AppDeps): Promise<void> {
  const { prisma, storage } = deps;
  try {
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    // Progress is only for show: skip pages while an update is in flight, and ignore failures.
    let saving: Promise<unknown> | null = null;
    const pages = await extractPages(await storage.download(doc.storagePath), (pagesRead, total) => {
      saving ??= prisma.document
        .update({ where: { id: documentId }, data: { pages: total, pagesRead } })
        .catch(() => {})
        .finally(() => {
          saving = null;
        });
    });
    await saving; // so it can't land after the final update below
    const drafts = chunkPages(pages);
    if (drafts.length === 0) throw new BlankPdfError();

    await prisma.$transaction(
      async (tx) => {
        await tx.chunk.deleteMany({ where: { documentId } });
        await insertChunks(tx, documentId, drafts);
        await tx.document.update({
          where: { id: documentId },
          data: {
            status: "ready",
            pages: pages.length,
            pagesRead: pages.length,
            error: null,
            embedStatus: "running",
            chunksTotal: drafts.length,
            chunksEmbedded: 0,
          },
        });
      },
      { timeout: 30_000 },
    );
  } catch (err) {
    if (!(err instanceof BlankPdfError)) console.error(`processing failed for document ${documentId}:`, err);
    try {
      await prisma.document.update({ where: { id: documentId }, data: { status: "failed", error: userMessage(err) } });
    } catch (updateErr) {
      console.error(`could not mark document ${documentId} failed:`, updateErr);
    }
    return;
  }
  await runEmbedding(documentId, deps);
}
