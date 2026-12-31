import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { searchChunks } from "../src/rag/retrieval.js";
import { findUnembedded, insertChunks, saveEmbeddings } from "../src/rag/vectors.js";
import { createTestUser } from "./helpers.js";

// Hand-made 768-dim vectors, so you can predict every distance on paper.
// axis(i) points along dimension i; two different axes are at 90°, cosine distance 1.
const DIM = 768;
const axis = (i: number) => Array.from({ length: DIM }, (_, d) => (d === i ? 1 : 0));
/** Mostly axis(a) with a little axis(b): close to axis(a), not identical. */
const mix = (a: number, b: number, w: number) => axis(a).map((v, d) => v * (1 - w) + axis(b)[d]! * w);

async function seed(chunks: Array<{ text: string; vec: number[] }>): Promise<string> {
  const user = await createTestUser();
  const id = randomUUID();
  await prisma.document.create({
    data: { id, userId: user.id, name: "r.pdf", fingerprint: id, storagePath: `${user.id}/${id}.pdf`, sizeBytes: 1, status: "ready" },
  });
  const drafts = chunks.map((c, i) => ({ index: i, pageStart: i + 1, pageEnd: i + 1, text: c.text }));
  await insertChunks(prisma, id, drafts);
  const saved = await findUnembedded(prisma, id); // same order as drafts
  await saveEmbeddings(prisma, saved.map((s, i) => ({ id: s.id, embedding: chunks[i]!.vec })));
  return id;
}

describe("searchChunks (pgvector)", () => {
  let doc: string;
  let other: string;

  // helpers.ts deletes test users (and their documents) after every test, so seed per test.
  beforeEach(async () => {
    // Index order is deliberately NOT similarity order.
    doc = await seed([
      { text: "cats (axis 1)", vec: axis(1) },
      { text: "dogs, mostly (axis 0 + a bit of 1)", vec: mix(0, 1, 0.2) },
      { text: "dogs (axis 0)", vec: axis(0) },
      { text: "dogs, loosely (axis 0 + more of 2)", vec: mix(0, 2, 0.4) },
    ]);
    // A second document whose chunk matches the query perfectly; it must never leak in.
    other = await seed([{ text: "other document's dogs", vec: axis(0) }]);
  });

  it("orders by cosine distance, nearest first", async () => {
    const hits = await searchChunks(prisma, doc, axis(0), 3);
    expect(hits.map((h) => h.text)).toEqual([
      "dogs (axis 0)",
      "dogs, mostly (axis 0 + a bit of 1)",
      "dogs, loosely (axis 0 + more of 2)",
    ]);
  });

  it("returns the real distance: 0 for an identical vector, growing as vectors differ", async () => {
    const hits = await searchChunks(prisma, doc, axis(0), 3);
    expect(hits[0]!.distance).toBeCloseTo(0, 5);
    expect(hits[1]!.distance).toBeGreaterThan(0);
    expect(hits[2]!.distance).toBeGreaterThan(hits[1]!.distance);
  });

  it("returns at most k chunks", async () => {
    expect(await searchChunks(prisma, doc, axis(0), 2)).toHaveLength(2);
  });

  it("only searches the given document", async () => {
    const hits = await searchChunks(prisma, doc, axis(0), 10);
    expect(hits.map((h) => h.text)).not.toContain("other document's dogs");
    expect(await searchChunks(prisma, other, axis(0), 10)).toHaveLength(1);
  });

  it("drops chunks beyond the cut-off: an unrelated chunk (distance 1) is never returned", async () => {
    const hits = await searchChunks(prisma, doc, axis(0), 10);
    expect(hits.map((h) => h.text)).not.toContain("cats (axis 1)");
  });

  it("returns [] for an off-topic query", async () => {
    expect(await searchChunks(prisma, doc, axis(5), 10)).toEqual([]);
  });
});
