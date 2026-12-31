import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db.js";
import { findUnembedded, insertChunks, saveEmbeddings, toVectorLiteral } from "../src/rag/vectors.js";
import { createTestUser } from "./helpers.js";

/** 768 numbers, all 0 except a 1 at position `i`, so every vector here is different. */
const axis = (i: number) => Array.from({ length: 768 }, (_, d) => (d === i ? 1 : 0));

describe("saveEmbeddings (pgvector)", () => {
  let docId: string;
  let ids: number[];

  beforeEach(async () => {
    const user = await createTestUser();
    docId = randomUUID();
    await prisma.document.create({
      data: { id: docId, userId: user.id, name: "s.pdf", fingerprint: docId, storagePath: `${user.id}/${docId}.pdf`, sizeBytes: 1 },
    });
    await insertChunks(
      prisma,
      docId,
      [0, 1, 2, 3].map((index) => ({ index, pageStart: 1, pageEnd: 1, text: `Chunk ${index}` })),
    );
    ids = (await findUnembedded(prisma, docId)).map((c) => c.id);
  });

  /** Chunk id → its stored vector as text, or null. */
  async function stored(): Promise<Map<number, string | null>> {
    const rows = await prisma.$queryRaw<{ id: number; v: string | null }[]>`
      SELECT id, embedding::text AS v FROM chunks WHERE document_id = ${docId}::uuid`;
    return new Map(rows.map((r) => [r.id, r.v]));
  }

  it("gives each chunk its own vector", async () => {
    // Not in id order, so matching by position instead of by id would fail.
    await saveEmbeddings(prisma, [
      { id: ids[2]!, embedding: axis(2) },
      { id: ids[0]!, embedding: axis(0) },
      { id: ids[1]!, embedding: axis(1) },
    ]);
    const saved = await stored();
    for (const i of [0, 1, 2]) expect(saved.get(ids[i]!)).toBe(toVectorLiteral(axis(i)));
  });

  it("leaves other chunks alone", async () => {
    await saveEmbeddings(prisma, [{ id: ids[0]!, embedding: axis(0) }]);
    expect((await stored()).get(ids[3]!)).toBeNull();
  });

  it("does nothing for an empty list", async () => {
    await expect(saveEmbeddings(prisma, [])).resolves.toBeUndefined();
  });

  it("saves a whole batch with one statement", async () => {
    // Forwards to the real database, counting the statements on the way.
    const run = vi.fn(prisma.$executeRaw.bind(prisma));
    const counting = new Proxy(prisma, {
      get: (target, key) => (key === "$executeRaw" ? run : Reflect.get(target, key)),
    });
    await saveEmbeddings(counting, ids.map((id, i) => ({ id, embedding: axis(i) })));
    expect(run).toHaveBeenCalledTimes(1);
    expect((await stored()).get(ids[3]!)).toBe(toVectorLiteral(axis(3)));
  });
});
