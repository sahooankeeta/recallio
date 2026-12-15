// The only module (with retrieval.ts) that touches the chunks.embedding vector column,
// which Prisma doesn't model, so it goes through raw SQL.
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import type { ChunkDraft } from "./chunking.js";

const BATCH = 200;

/** pgvector text form: "[0.1,0.2,...]". */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

export async function insertChunks(
  prisma: PrismaClient,
  documentId: string,
  drafts: ChunkDraft[],
  embeddings: number[][],
): Promise<void> {
  if (drafts.length !== embeddings.length) throw new Error("insertChunks: drafts/embeddings length mismatch");
  for (let i = 0; i < drafts.length; i += BATCH) {
    const rows = drafts.slice(i, i + BATCH).map(
      (d, j) =>
        Prisma.sql`(${documentId}::uuid, ${d.index}, ${d.pageStart}, ${d.pageEnd}, ${d.text}, ${toVectorLiteral(embeddings[i + j] as number[])}::vector)`,
    );
    await prisma.$executeRaw`
      INSERT INTO chunks (document_id, index, page_start, page_end, text, embedding)
      VALUES ${Prisma.join(rows)}`;
  }
}
