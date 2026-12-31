import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { env } from "../src/env.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { FakeLLM } from "./fakes.js";
import { createTestUser, testApp } from "./helpers.js";
import { distinctEmbeddings, q, seedDoc } from "./quizSetup.js";

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** An app, a second user, and a seeded ready document whose owner is `token`. */
async function setup(llm = new FakeLLM(), data: Prisma.DocumentUpdateInput = {}) {
  const jobs: Promise<void>[] = [];
  const { app, auth: fakeAuth } = await testApp({ llm, runJob: (p) => jobs.push(p) });
  const id = await seedDoc();
  const doc = await prisma.document.update({ where: { id }, data });
  const token = fakeAuth.tokenFor({ id: doc.userId, email: "owner@recallio.test" });
  const url = `/documents/${id}/quiz`;
  return {
    jobs,
    post: (payload?: object, as = token) => app.inject({ method: "POST", url, headers: auth(as), payload }),
    next: (payload: object, as = token) =>
      app.inject({ method: "POST", url: `${url}/next`, headers: auth(as), payload }),
    get: (as = token) => app.inject({ method: "GET", url, headers: auth(as) }),
  };
}

describe("quiz endpoints", () => {
  it("reports status none before any quiz", async () => {
    const { get } = await setup();
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "none", topic: null, expected: 0, error: null, questions: [], batch_start: 0, loading: 0 });
  });

  it("uses the default count when the request has no body", async () => {
    const { post, jobs } = await setup();
    const res = await post();
    await Promise.all(jobs);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({
      status: "generating",
      topic: null,
      expected: env.QUIZ_DEFAULT_COUNT,
      error: null,
      questions: [],
      batch_start: 0,
      loading: 3,
    });
    expect(jobs).toHaveLength(1);
  });

  it("generates a quiz that GET returns with only the public fields", async () => {
    const llm = new FakeLLM(
      [{ questions: [{ ...q("Q1"), internal: "secret" }, q("Q2")] }],
      distinctEmbeddings(),
    );
    const { post, get, jobs } = await setup(llm);
    expect((await post({ count: 2 })).statusCode).toBe(202);
    await Promise.all(jobs);
    expect((await get()).json()).toEqual({
      status: "ready",
      topic: null,
      expected: 2,
      error: null,
      questions: [q("Q1"), q("Q2")],
      batch_start: 0,
      loading: 0,
    });
  });

  it("trims the topic and searches the document for it", async () => {
    const llm = new FakeLLM([{ questions: [q("Q1")] }]);
    const { post, jobs } = await setup(llm);
    const res = await post({ count: 1, topic: "  honey bees " });
    await Promise.all(jobs);
    expect(res.json().topic).toBe("honey bees");
    expect(llm.embedCalls[0]).toEqual({ texts: ["honey bees"], task: "query" });
  });

  it("treats a blank topic as no topic", async () => {
    const { post, jobs } = await setup();
    const res = await post({ topic: "   " });
    await Promise.all(jobs);
    expect(res.statusCode).toBe(202);
    expect(res.json().topic).toBeNull();
  });

  it("clears the previous quiz when a new one starts", async () => {
    const { post, jobs } = await setup(new FakeLLM(), {
      quizStatus: "failed",
      quizError: "old error",
      quizTopic: "old topic",
      quizQuestions: [q("Old")],
    });
    const res = await post({ count: 3 });
    await Promise.all(jobs);
    expect(res.json()).toEqual({ status: "generating", topic: null, expected: 3, error: null, questions: [], batch_start: 0, loading: 3 });
  });

  it("rejects a count outside 1 to 20 and a topic over 100 characters", async () => {
    const { post, jobs } = await setup();
    for (const body of [{ count: 0 }, { count: 21 }, { count: 1.5 }, { topic: "x".repeat(101) }]) {
      expect((await post(body)).statusCode).toBe(422);
    }
    expect(jobs).toHaveLength(0);
  });

  it("answers 409 when the document isn't ready", async () => {
    const { post, jobs } = await setup(new FakeLLM(), { status: "processing" });
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "Document isn't ready yet" });
    expect(jobs).toHaveLength(0);
  });

  it("starts a whole-document quiz while embedding is running", async () => {
    const { post, jobs } = await setup(new FakeLLM(), { embedStatus: "running" });
    expect((await post()).statusCode).toBe(202);
    await Promise.all(jobs);
  });

  it.each(["running", "failed"])("refuses a topic quiz while embedding is %s", async (embedStatus) => {
    const { post, jobs } = await setup(new FakeLLM(), { embedStatus });
    const res = await post({ topic: "bees" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "Still indexing this document. Try again shortly." });
    expect(jobs).toHaveLength(0);
  });

  it("answers 409 while generating and leaves the questions so far alone", async () => {
    const { post, get, jobs } = await setup(new FakeLLM(), {
      quizStatus: "generating",
      quizQuestions: [q("Q1")],
    });
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail: "A quiz is already being generated" });
    expect((await get()).json().questions).toEqual([q("Q1")]);
    expect(jobs).toHaveLength(0);
  });

  it("starts only one job for two simultaneous requests", async () => {
    // The model doesn't answer until both requests have, so the first job can't finish early.
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { post, jobs } = await setup(new FakeLLM(() => gate.then(() => ({ questions: [] }))));
    const codes = (await Promise.all([post(), post()])).map((r) => r.statusCode).sort();
    release();
    await Promise.all(jobs);
    expect(codes).toEqual([202, 409]);
    expect(jobs).toHaveLength(1);
  });

  it("hides another user's document", async () => {
    const { post, get } = await setup();
    const stranger = await createTestUser();
    expect((await post({}, stranger.token)).statusCode).toBe(404);
    expect((await get(stranger.token)).statusCode).toBe(404);
  });
});

describe("POST /quiz/next", () => {
  const questions = Array.from({ length: 8 }, (_, i) => q(`Q${i + 1}`));
  const paused = { quizStatus: "paused", quizExpected: 10, quizBatchesDone: 2, quizBatchStart: 3, quizQuestions: questions };
  const lastBatch = () => new FakeLLM(() => ({ questions: [q("Q9"), q("Q10")] }), distinctEmbeddings());

  it("starts one job for two simultaneous requests", async () => {
    const { next, get, jobs } = await setup(lastBatch(), paused);
    const replies = await Promise.all([next({ have: 8 }), next({ have: 8 })]);
    expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 202]);
    expect(replies.find((r) => r.statusCode === 202)?.json()).toMatchObject({ status: "generating", loading: 2 });
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
    const quiz = (await get()).json();
    expect(quiz).toMatchObject({ status: "ready", batch_start: 8, loading: 0 });
    expect(quiz.questions).toHaveLength(10);
  });

  it.each([
    ["an out-of-date count", {}, 3],
    ["a running batch", { quizStatus: "generating" }, 8],
    ["a finished quiz", { quizStatus: "ready" }, 8],
  ])("ignores %s", async (_name, data, have) => {
    const { next, jobs } = await setup(lastBatch(), { ...paused, ...data });
    const res = await next({ have });
    expect(res.statusCode).toBe(200);
    expect(res.json().questions).toHaveLength(8);
    expect(jobs).toHaveLength(0);
  });

  it("needs a whole number and hides another user's document", async () => {
    const { next } = await setup(lastBatch(), paused);
    expect((await next({})).statusCode).toBe(422);
    expect((await next({ have: -1 })).statusCode).toBe(422);
    expect((await next({ have: 8 }, (await createTestUser()).token)).statusCode).toBe(404);
  });

  it("a new quiz can replace a paused one", async () => {
    const { post, jobs } = await setup(new FakeLLM(), paused);
    const res = await post({ count: 5 });
    await Promise.all(jobs);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ questions: [], batch_start: 0, loading: 3 });
  });
});
