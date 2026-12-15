import type { AppDeps } from "../app.js";
import { LLMError } from "../llm.js";
import { chunkPages } from "./chunking.js";
import { ExtractError, extractPages } from "./extract.js";
import { insertChunks } from "./vectors.js";

const BLANK_MESSAGE = "No text found — scanned PDFs aren't supported yet";

class BlankPdfError extends Error {}

function userMessage(err: unknown): string {
  if (err instanceof BlankPdfError) return BLANK_MESSAGE;
  if (err instanceof ExtractError) return "Could not read this PDF";
  if (err instanceof LLMError) return "Embedding service unavailable, try again";
  return "Processing failed";
}

/** Extract, chunk, embed and store a document. Never throws: failures set status=failed. */
export async function runProcessing(documentId: string, deps: AppDeps): Promise<void> {
  const { prisma, storage, llm } = deps;
  try {
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    const pages = await extractPages(await storage.download(doc.storagePath));
    const drafts = chunkPages(pages);
    if (drafts.length === 0) throw new BlankPdfError();

    const embeddings = await llm.embed(
      drafts.map((d) => d.text),
      "document",
    );
    await prisma.chunk.deleteMany({ where: { documentId } });
    await insertChunks(prisma, documentId, drafts, embeddings);
    await prisma.document.update({
      where: { id: documentId },
      data: { status: "ready", pages: pages.length, error: null },
    });
  } catch (err) {
    if (!(err instanceof BlankPdfError)) console.error(`processing failed for document ${documentId}:`, err);
    try {
      await prisma.document.update({ where: { id: documentId }, data: { status: "failed", error: userMessage(err) } });
    } catch (updateErr) {
      console.error(`could not mark document ${documentId} failed:`, updateErr);
    }
  }
}
