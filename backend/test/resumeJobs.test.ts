import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { findInterrupted, resumeJobs } from "../src/rag/resumeJobs.js";
import { FakeLLM, FakeStorage } from "./fakes.js";
import "./helpers.js";
import { makePdf } from "./pdfs.js";
import { depsFor, seedDoc } from "./quizSetup.js";

const load = (id: string) => prisma.document.findUniqueOrThrow({ where: { id } });

/** A document left in the state `data`, then resumed as the server does when it starts. */
async function resume(data: Prisma.DocumentUpdateInput, llm = new FakeLLM(), storage = new FakeStorage()) {
  const id = await seedDoc();
  const doc = await prisma.document.update({ where: { id }, data });
  storage.put(doc.storagePath, makePdf(["Text about cats."]));
  // The database is shared with real documents: only ever resume this test's own.
  const mine = (await findInterrupted(prisma)).filter((d) => d.id === id);
  await resumeJobs(mine, { ...depsFor(llm), storage });
  return { found: mine.length, doc: await load(id), llm };
}

describe("resuming jobs after a restart", () => {
  it("finishes reading and embedding a PDF", async () => {
    const { doc } = await resume({ status: "processing", embedStatus: "none", chunksTotal: 0, chunksEmbedded: 0 });
    expect(doc).toMatchObject({ status: "ready", pages: 1, embedStatus: "ready", chunksTotal: 1, chunksEmbedded: 1 });
  });

  it("finishes embedding", async () => {
    const { doc } = await resume({ embedStatus: "running" });
    expect(doc.embedStatus).toBe("ready");
  });

  it("leaves finished and failed work alone", async () => {
    expect((await resume({})).found).toBe(0);
    expect((await resume({ embedStatus: "failed" })).found).toBe(0);
    expect((await resume({ status: "failed" })).found).toBe(0);
  });
});
