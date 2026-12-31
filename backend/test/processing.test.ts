import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { LLMError } from "../src/llm.js";
import { cleanText, extractPages } from "../src/rag/extract.js";
import { toVectorLiteral } from "../src/rag/vectors.js";
import { beforeEmbed, FakeLLM, type FakeStorage } from "./fakes.js";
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

  it("extractPages reports each page as it is read", async () => {
    const seen: number[][] = [];
    await extractPages(makePdf(["One", "Two", "Three"]), (read, total) => seen.push([read, total]));
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it("cleanText removes what Postgres can't store and keeps the rest", () => {
    expect(cleanText("a\u0000b\n\tc 😀 é")).toBe("ab\n\tc 😀 é");
    expect(cleanText("half \ud83d emoji")).toBe("half \ufffd emoji");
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
    expect(doc).toMatchObject({ pages: 2, pagesRead: 2 });
    const count = await prisma.chunk.count({ where: { documentId: id } });
    expect(count).toBeGreaterThan(0);
    const rows = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM chunks WHERE document_id = ${id}::uuid AND embedding IS NOT NULL`;
    expect(Number(rows[0]?.n)).toBe(count);
    expect(doc).toMatchObject({ embedStatus: "ready", chunksTotal: count, chunksEmbedded: count });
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

  it("is ready with chunks saved before embedding starts", async () => {
    let seen: object | null = null;
    let id = "";
    const llm = beforeEmbed(new FakeLLM(), async () => {
      const doc = await prisma.document.findUniqueOrThrow({ where: { id }, include: { chunks: true } });
      seen = { status: doc.status, embedStatus: doc.embedStatus, hasChunks: doc.chunks.length > 0 };
    });
    const s = await setup(llm);
    app = s.app;
    id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    await post(s.app, s.user, id);
    await settle();
    expect(seen).toEqual({ status: "ready", embedStatus: "running", hasChunks: true });
  });

  it("reprocessing a failed document starts clean", async () => {
    const s = await setup();
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    await prisma.chunk.createMany({
      data: [0, 1, 2].map((index) => ({ documentId: id, index, pageStart: 1, pageEnd: 1, text: "old" })),
    });
    await prisma.document.update({ where: { id }, data: { status: "failed", chunksTotal: 3, chunksEmbedded: 2, pages: 9, pagesRead: 4 } });
    expect((await post(s.app, s.user, id)).json()).toMatchObject({ status: "processing", pages: null, pages_read: 0 });
    await settle();
    const doc = await prisma.document.findUniqueOrThrow({ where: { id }, include: { chunks: true } });
    expect(doc.chunks.map((c) => c.text)).not.toContain("old");
    expect(doc).toMatchObject({ chunksTotal: doc.chunks.length, chunksEmbedded: doc.chunks.length });
  });

  it("embedding failure keeps the document ready", async () => {
    const llm = new FakeLLM([], () => {
      throw new LLMError("boom secret-ish detail");
    });
    const s = await setup(llm);
    app = s.app;
    const id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    await post(s.app, s.user, id);
    await settle();
    const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(doc).toMatchObject({ status: "ready", error: null, embedStatus: "failed" });
    expect(await prisma.chunk.count({ where: { documentId: id } })).toBeGreaterThan(0);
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

describe("embed retry", () => {
  const retry = (app: FastifyInstance, user: TestUser, id: string) =>
    app.inject({ method: "POST", url: `/documents/${id}/embed`, headers: bearer(user) });

  /** A processed document whose embedStatus is then set to `embedStatus`. */
  async function processed(embedStatus: string) {
    const s = await setup();
    const id = await newDoc(s.user, s.storage, makePdf(["Some real text."]));
    await post(s.app, s.user, id);
    await settle();
    await prisma.document.update({ where: { id }, data: { embedStatus } });
    return { ...s, id };
  }

  it("restarts a failed embedding", async () => {
    const { app, user, id } = await processed("failed");
    await prisma.$executeRaw`UPDATE chunks SET embedding = NULL WHERE document_id = ${id}::uuid`;
    const res = await retry(app, user, id);
    expect(res.statusCode).toBe(202);
    expect(res.json().embed_status).toBe("running");
    await settle();
    const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(doc).toMatchObject({ embedStatus: "ready", chunksEmbedded: doc.chunksTotal });
    await app.close();
  });

  it.each(["ready", "running"])("answers 409 when embedding is %s", async (embedStatus) => {
    const { app, user, id } = await processed(embedStatus);
    const res = await retry(app, user, id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "This document doesn't need indexing" });
    await app.close();
  });

  it("hides another user's document", async () => {
    const { app, id } = await processed("failed");
    expect((await retry(app, await createTestUser(), id)).statusCode).toBe(404);
    await app.close();
  });
});
