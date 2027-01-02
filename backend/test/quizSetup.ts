import { randomUUID } from "node:crypto";
import type { AppDeps } from "../src/app.js";
import { prisma } from "../src/db.js";
import { findUnembedded, insertChunks, saveEmbeddings } from "../src/rag/vectors.js";
import { FakeAuth, FakeLLM, FakeStorage } from "./fakes.js";
import { createTestUser } from "./helpers.js";

export const q = (prompt: string) => ({
  prompt,
  options: ["a", "b", "c", "d"],
  answer: 1,
});

/** One-hot vectors, different for every text ever embedded, so no two questions look alike. */
export function distinctEmbeddings() {
  let next = 0;
  return (texts: string[]) =>
    texts.map(() => {
      const hot = next++;
      return Array.from({ length: 768 }, (_, i) => (i === hot ? 1 : 0));
    });
}

/** Creates a user and a document with `n` seeded chunks (one page each). */
export async function seedDoc(n = 6): Promise<string> {
  const user = await createTestUser();
  const id = randomUUID();
  await prisma.document.create({
    data: {
      id,
      userId: user.id,
      name: "n.pdf",
      fingerprint: id,
      storagePath: `${user.id}/${id}.pdf`,
      sizeBytes: 1,
      status: "ready",
      embedStatus: "ready",
      chunksTotal: n,
      chunksEmbedded: n,
    },
  });
  const drafts = Array.from({ length: n }, (_, i) => ({
    index: i,
    pageStart: i + 1,
    pageEnd: i + 1,
    text: `Chunk number ${i} talks about topic ${i}.`,
  }));
  const zero = Array.from({ length: 768 }, () => 0.01);
  await insertChunks(prisma, id, drafts);
  const saved = await findUnembedded(prisma, id);
  await saveEmbeddings(prisma, saved.map((c) => ({ id: c.id, embedding: zero })));
  return id;
}

export const depsFor = (llm: FakeLLM): AppDeps => ({
  prisma,
  auth: new FakeAuth(),
  storage: new FakeStorage(),
  llm,
});

/** Every text gets the vector `seedDoc` gives its chunks: distance 0, so everything matches. */
export const nearEmbeddings = (texts: string[]) => texts.map(() => Array.from({ length: 768 }, () => 0.01));

/** One-hot vectors, about 0.96 away from `seedDoc`'s chunks: nothing matches. */
export const farEmbeddings = (texts: string[]) =>
  texts.map(() => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
