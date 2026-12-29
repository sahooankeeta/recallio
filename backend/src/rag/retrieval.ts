// With vectors.ts, the only module that touches the chunks.embedding vector column.
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { toVectorLiteral } from "./vectors.js";

export type RetrievedChunk = {
  id: number;
  index: number;
  pageStart: number;
  pageEnd: number;
  text: string;
  distance: number;
};

/**
 * YOUR TURN: rewrite this function.
 *
 * Right now it ignores the embedding and returns the first `k` chunks by `index`
 * (distance 0). Real retrieval asks pgvector for the nearest chunks by cosine distance:
 *
 *   const literal = toVectorLiteral(queryEmbedding);
 *   const rows = await prisma.$queryRaw<...>(Prisma.sql`
 *     SELECT id, index, page_start AS "pageStart", page_end AS "pageEnd", text,
 *            embedding <=> ${literal}::vector AS distance
 *     FROM chunks
 *     WHERE document_id = ${documentId}::uuid
 *     ORDER BY embedding <=> ${literal}::vector
 *     LIMIT ${k}`);
 *
 * Also add a max-distance cut-off (drop rows whose distance is above some threshold),
 * so an off-topic query returns `[]` instead of the least-bad chunks.
 * Results must be best first (smallest distance first).
 */
// YOUR TURN: rewrite this function (see doc comment).
export async function searchChunks(
  prisma: PrismaClient,
  documentId: string,
  queryEmbedding: number[],
  k: number,
): Promise<RetrievedChunk[]> {
  const MAX_DISTANCE = 0.4

  const literal = toVectorLiteral(queryEmbedding)
  const rows = await prisma.$queryRaw<RetrievedChunk[]>(Prisma.sql`
    SELECT id, index, page_start AS "pageStart", page_end AS "pageEnd", text,
           embedding <=> ${literal}::vector AS distance
    FROM chunks
    WHERE document_id = ${documentId}::uuid
    ORDER BY embedding <=> ${literal}::vector
    LIMIT ${k}`)
  return rows.filter((r) => r.distance <= MAX_DISTANCE)
}
