// The only module (with retrieval.ts) that touches the chunks.embedding vector column,
// which Prisma doesn't model, so it goes through raw SQL.
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { ChunkDraft } from "./chunking.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type ChunkEmbedding = { id: number; embedding: number[] };

/** pgvector text form: "[0.1,0.2,...]". */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

/** Saves the chunks' text. Their embeddings stay NULL until `saveEmbeddings`. */
export async function insertChunks(db: Db, documentId: string, drafts: ChunkDraft[]): Promise<void> {
  await db.chunk.createMany({
    data: drafts.map((d) => ({
      documentId,
      index: d.index,
      pageStart: d.pageStart,
      pageEnd: d.pageEnd,
      text: d.text,
    })),
  });
}

/** The document's chunks that have no embedding yet, in reading order. */
export async function findUnembedded(db: Db, documentId: string): Promise<{ id: number; text: string }[]> {
  return db.$queryRaw<{ id: number; text: string }[]>`
    SELECT id, text FROM chunks
    WHERE document_id = ${documentId}::uuid AND embedding IS NULL
    ORDER BY index`;
}

/**
 * Fills in the embeddings of chunks that are already saved.
 *
 * YOUR TURN: this works, but sends one UPDATE per chunk, so 100 chunks means 100 trips to
 * the database. Rewrite it to save the whole batch with a single statement.
 */
export async function saveEmbeddings(db: Db, rows: ChunkEmbedding[]): Promise<void> {
  for (const { id, embedding } of rows) {
    await db.$executeRaw`UPDATE chunks SET embedding = ${toVectorLiteral(embedding)}::vector WHERE id = ${id}`;
  }
}
