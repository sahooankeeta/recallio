import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { findInterrupted, resumeJobs } from "../src/rag/resumeJobs.js";
import { FakeLLM, FakeStorage } from "./fakes.js";
import "./helpers.js";
import { makePdf } from "./pdfs.js";
import { depsFor, distinctEmbeddings, q, seedDoc } from "./quizSetup.js";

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

  it("carries on with a quiz, keeping its questions", async () => {
    const llm = new FakeLLM([{ questions: [q("Q4"), q("Q5")] }], distinctEmbeddings());
    const { doc } = await resume(
      { quizStatus: "generating", quizExpected: 5, quizBatchesDone: 1, quizQuestions: [q("Q1"), q("Q2"), q("Q3")] },
      llm,
    );
    expect(doc.quizStatus).toBe("ready");
    expect(doc.quizQuestions).toHaveLength(5);
  });

  it("leaves finished, paused and failed work alone", async () => {
    expect((await resume({})).found).toBe(0);
    expect((await resume({ quizStatus: "paused", embedStatus: "failed" })).found).toBe(0);
    expect((await resume({ status: "failed" })).found).toBe(0);
  });
});
