import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { FakeLLM } from "./fakes.js";
import { createTestUser, testApp } from "./helpers.js";
import { distinctEmbeddings, q, seedDoc } from "./quizSetup.js";

const three = () => new FakeLLM([{ questions: [q("Q1"), q("Q2"), q("Q3")] }], distinctEmbeddings());

/** An app and a seeded ready document whose owner is `token`. */
async function setup(llm = three(), data: Prisma.DocumentUpdateInput = {}) {
  const { app, auth: fakeAuth } = await testApp({ llm });
  const id = await seedDoc();
  const doc = await prisma.document.update({ where: { id }, data });
  const token = fakeAuth.tokenFor({ id: doc.userId, email: "owner@recallio.test" });
  return {
    llm,
    post: (payload?: object, as = token) =>
      app.inject({ method: "POST", url: `/documents/${id}/quiz`, headers: { authorization: `Bearer ${as}` }, payload }),
  };
}

describe("POST /documents/:id/quiz", () => {
  it("returns the first batch, with the default count when there is no body", async () => {
    const res = await (await setup()).post();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      expected: env.QUIZ_DEFAULT_COUNT,
      questions: [q("Q1"), q("Q2"), q("Q3")],
      next_batch: 1,
      next_size: 5,
    });
  });

  it("continues from the questions it is sent, returning only new ones", async () => {
    const llm = new FakeLLM([{ questions: [{ ...q("Q4"), internal: "secret" }, q("Q5")] }], distinctEmbeddings());
    const { post } = await setup(llm);
    const res = await post({ count: 5, batch: 1, questions: [q("Q1"), q("Q2"), q("Q3")] });
    expect(res.json()).toEqual({ expected: 5, questions: [q("Q4"), q("Q5")], next_batch: null, next_size: 0 });
  });

  it("trims the topic and searches the document for it", async () => {
    const { post, llm } = await setup();
    await post({ topic: "  honey bees " });
    expect(llm.embedCalls[0]).toEqual({ texts: ["honey bees"], task: "query" });
  });

  it("treats a blank topic as no topic", async () => {
    const { post, llm } = await setup();
    expect((await post({ topic: "   " })).statusCode).toBe(200);
    expect(llm.embedCalls.every((c) => c.task === "document")).toBe(true);
  });

  it("rejects invalid input without calling the model", async () => {
    const { post, llm } = await setup();
    const bad = [
      { count: 0 }, { count: 21 }, { count: 1.5 }, { topic: "x".repeat(101) }, { batch: -1 },
      { questions: [{ prompt: "p", options: ["a"], answer: 0 }] },
      { questions: [{ ...q("p"), answer: 4 }] },
      { questions: Array.from({ length: 21 }, () => q("p")) },
    ];
    for (const body of bad) expect((await post(body)).statusCode).toBe(422);
    expect(llm.prompts).toHaveLength(0);
  });

  it("explains when no questions could be made", async () => {
    const res = await (await setup(new FakeLLM(() => new Error("boom")))).post();
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ detail: "Couldn't generate questions from this document. Try again." });
  });

  it("answers 409 when the document isn't ready", async () => {
    const res = await (await setup(three(), { status: "processing" })).post();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "Document isn't ready yet" });
  });

  it("makes a whole-document quiz while embedding is running", async () => {
    expect((await (await setup(three(), { embedStatus: "running" })).post()).statusCode).toBe(200);
  });

  it.each(["running", "failed"])("refuses a topic quiz while embedding is %s", async (embedStatus) => {
    const res = await (await setup(three(), { embedStatus })).post({ topic: "bees" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "Still indexing this document. Try again shortly." });
  });

  it("hides another user's document", async () => {
    const { post } = await setup();
    expect((await post({}, (await createTestUser()).token)).statusCode).toBe(404);
  });
});
