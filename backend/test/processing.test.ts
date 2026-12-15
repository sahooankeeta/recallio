import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { LLMError } from "../src/llm.js";
import { extractPages } from "../src/rag/extract.js";
import { chunkPages } from "../src/rag/chunking.js";
import { toVectorLiteral } from "../src/rag/vectors.js";
import { FakeLLM, type FakeStorage } from "./fakes.js";
import { createTestUser, testApp, type TestUser } from "./helpers.js";
import { makePdf } from "./pdfs.js";

const bearer = (user: TestUser) => ({ authorization: `Bearer ${user.token}` });

const jobs: Promise<void>[] = [];
const runJob = (p: Promise<void>) => {
  jobs.push(p);
};
const settle = async () => {
  await Promise.all(jobs.splice(0));
};

async function setup(llm?: FakeLLM) {
  const built = await testApp({ runJob, ...(llm ? { llm } : {}) });
  const user = await createTestUser();
  return { ...built, user };
}

async function newDoc(user: TestUser, storage: FakeStorage, pdf: Uint8Array) {
  const id = randomUUID();
  const storagePath = `${user.id}/${id}.pdf`;
  storage.put(storagePath, pdf);
  await prisma.document.create({
    data: { id, userId: user.id, name: "n.pdf", fingerprint: id, storagePath, sizeBytes: pdf.length },
  });
  return id;
}

const post = (app: FastifyInstance, user: TestUser, id: string) =>
  app.inject({ method: "POST", url: `/documents/${id}/process`, headers: bearer(user) });

describe("pure helpers", () => {
  it("extractPages returns text per page", async () => {
    const pages = await extractPages(makePdf(["Hello (world) first page", "Second page here"]));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("Hello (world) first page");
    expect(pages[1]).toContain("Second page here");
  });

  it("chunkPages placeholder", () => {
    const chunks = chunkPages(["a".repeat(2500), "   ", "b".repeat(10)]);
    expect(chunks.filter((c) => c.pageStart === 1).map((c) => c.index)).toEqual([0, 1, 2]);
    expect(chunks).toHaveLength(4);
    expect(chunks[3]).toMatchObject({ index: 3, pageStart: 3, pageEnd: 3 });
    expect(chunkPages(["", "  "])).toEqual([]);
  });

  it("toVectorLiteral formats numbers", () => {
    expect(toVectorLiteral([0.1, -2, 3.5])).toBe("[0.1,-2,3.5]");
  });
});

describe("processing", () => {
  let app: FastifyInstance;
  afterAll(async () => {
    await app?.close();
  });

  it("process success", async () => {
    const s = await setup();
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf(["First page text about cats.", "Second page about dogs."]));
    const res = await post(s.app, s.user, id);
    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe("processing");
    await settle();

    const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(doc.status).toBe("ready");
    expect(doc.pages).toBe(2);
    const count = await prisma.chunk.count({ where: { documentId: id } });
    expect(count).toBeGreaterThan(0);
    const rows = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM chunks WHERE document_id = ${id}::uuid AND embedding IS NOT NULL`;
    expect(Number(rows[0]?.n)).toBe(count);
    expect(s.llm.embedCalls).toHaveLength(1);
    expect(s.llm.embedCalls[0]?.task).toBe("document");
  });

  it("blank PDF fails without LLM calls", async () => {
    const s = await setup();
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf([""]));
    await post(s.app, s.user, id);
    await settle();
    const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(doc.status).toBe("failed");
    expect(doc.error).toBe("No text found — scanned PDFs aren't supported yet");
    expect(s.llm.embedCalls).toHaveLength(0);
  });

  it("LLMError marks failed", async () => {
    const llm = new FakeLLM([], () => {
      throw new LLMError("boom secret-ish detail");
    });
    const s = await setup(llm);
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    await post(s.app, s.user, id);
    await settle();
    const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(doc.status).toBe("failed");
    expect(doc.error).toBe("Embedding service unavailable, try again");
    expect(await prisma.chunk.count({ where: { documentId: id } })).toBe(0);
  });

  it("processing twice is 409", async () => {
    const s = await setup();
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    expect((await post(s.app, s.user, id)).statusCode).toBe(202);
    expect((await post(s.app, s.user, id)).statusCode).toBe(409);
    await settle();
    expect((await post(s.app, s.user, id)).statusCode).toBe(409); // ready
  });
});
