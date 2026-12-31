import { describe, expect, it } from "vitest";
import { LLMError } from "../src/llm.js";
import { parseQuestions, planBatches, sampleEvenly, splitSections } from "../src/rag/quiz.js";
import { type BatchRequest, generateQuizBatch } from "../src/rag/quizBatch.js";
import { FakeLLM } from "./fakes.js";
import "./helpers.js";
import { depsFor, distinctEmbeddings, q, seedDoc } from "./quizSetup.js";

describe("pure helpers", () => {
  it("planBatches", () => {
    expect(planBatches(5, 3, 5)).toEqual([3, 2]);
    expect(planBatches(10, 3, 5)).toEqual([3, 5, 2]);
    expect(planBatches(2, 3, 5)).toEqual([2]);
    expect(planBatches(3, 3, 5)).toEqual([3]);
  });

  it("splitSections proportional", () => {
    const ten = Array.from({ length: 10 }, (_, i) => i);
    const s = splitSections(ten, [3, 2]);
    expect(s.map((x) => x.length)).toEqual([6, 4]);
    expect(s.flat()).toEqual(ten);
    const one = splitSections([0], [3, 2]);
    expect(one).toHaveLength(2);
    expect(one.every((x) => x.length > 0)).toBe(true);
  });

  it("sampleEvenly returns all when they fit", () => {
    const chunks = [{ pageStart: 1, text: "abc" }, { pageStart: 2, text: "def" }];
    expect(sampleEvenly(chunks, 100, Math.random)).toEqual(chunks);
  });

  it("sampleEvenly uses random offset", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => ({ pageStart: i, text: "x".repeat(1000) }));
    const pick = (r: number) => sampleEvenly(chunks, 4000, () => r).map((c) => c.pageStart);
    expect(pick(0)).toEqual([0, 3, 6, 9]);
    expect(pick(0.4)).toEqual([1, 4, 7, 10]);
    expect(pick(0.9)).toEqual([2, 5, 8, 11]);
  });

  it("sampleEvenly never returns empty for non-empty input", () => {
    const chunks = [
      { pageStart: 1, text: "x".repeat(5000) },
      { pageStart: 2, text: "y".repeat(5000) },
    ];
    for (const r of [0, 0.5, 0.99]) expect(sampleEvenly(chunks, 10, () => r).length).toBeGreaterThan(0);
  });

  it("parseQuestions keeps well-formed questions and skips the rest", () => {
    const threeOptions = { ...q("B?"), options: ["a", "b", "c"] };
    const out = parseQuestions({ questions: [q("A?"), threeOptions, { prompt: "bad" }, null, q("C?")] });
    expect(out).toEqual([q("A?"), q("C?")]);
    expect(parseQuestions(null)).toEqual([]);
  });
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => q(`Q${from + i}`)) as BatchRequest["have"];
const reply = (from: number, to: number) => ({ questions: range(from, to) });
const run = (id: string, llm: FakeLLM, over: Partial<BatchRequest> = {}) =>
  generateQuizBatch(id, { count: 10, topic: null, batch: 0, have: [], ...over }, depsFor(llm));

// 10 questions are planned as 3 + 5 + 2.
describe("generateQuizBatch", () => {
  it("makes one batch per call and says what comes next", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([reply(1, 3), reply(4, 8), reply(9, 10)], distinctEmbeddings());
    expect(await run(id, llm)).toEqual({ questions: range(1, 3), nextBatch: 1, nextSize: 5 });
    expect(llm.prompts).toHaveLength(1);
    expect(await run(id, llm, { batch: 1, have: range(1, 3) })).toEqual({
      questions: range(4, 8), nextBatch: 2, nextSize: 2,
    });
    expect(await run(id, llm, { batch: 2, have: range(1, 8) })).toEqual({
      questions: range(9, 10), nextBatch: null, nextSize: 0,
    });
    expect(llm.prompts).toHaveLength(3);
  });

  it("embeds questions only once there are earlier ones to compare with", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([{ questions: [q("Q1"), q(" q1 "), q("Q2")] }, reply(3, 5)], distinctEmbeddings());
    const first = await run(id, llm);
    expect(first.questions).toEqual(range(1, 2));
    expect(llm.embedCalls).toHaveLength(0);
    await run(id, llm, { batch: 1, have: first.questions });
    expect(llm.embedCalls.map((c) => c.texts.length)).toEqual([5]); // 2 earlier + 3 new
  });

  it("skips a batch that adds nothing", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([{ questions: [] }, reply(4, 8)], distinctEmbeddings());
    expect(await run(id, llm)).toEqual({ questions: range(4, 8), nextBatch: 2, nextSize: 2 });
  });

  it("drops repeats and rewordings of the questions it was given, then tops up", async () => {
    const id = await seedDoc();
    // One direction per meaning: the rewording shares Q1's.
    const seen = new Map<string, number>();
    const embed = (texts: string[]) =>
      texts.map((text) => {
        const key = text.replace("Q1 reworded", "Q1");
        if (!seen.has(key)) seen.set(key, seen.size);
        return Array.from({ length: 768 }, (_, i) => (i === seen.get(key) ? 1 : 0));
      });
    const llm = new FakeLLM([{ questions: [q("  q2 "), q("Q1 reworded")] }, reply(4, 5)], embed);
    const out = await run(id, llm, { count: 5, batch: 1, have: range(1, 3) });
    expect(out).toEqual({ questions: range(4, 5), nextBatch: null, nextSize: 0 });
    expect(llm.prompts[0]).toContain("- Q1\n- Q2\n- Q3");
  });

  it("checks only the wording when questions can't be embedded", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([{ questions: [q("  q1 "), q("Q4")] }, reply(5, 5)], () => {
      throw new LLMError("quota", true);
    });
    expect((await run(id, llm, { count: 5, batch: 1, have: range(1, 3) })).questions).toEqual(range(4, 5));
  });

  it("ends the quiz with the earlier questions when later model calls fail", async () => {
    const id = await seedDoc();
    const out = await run(id, new FakeLLM(() => new Error("boom")), { batch: 1, have: range(1, 3) });
    expect(out).toEqual({ questions: [], nextBatch: null, nextSize: 0 });
  });

  it("throws when there would be no questions at all", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM(() => ({ questions: [{ prompt: "no options" }] }));
    await expect(run(id, llm)).rejects.toThrow("Couldn't generate questions from this document. Try again.");
  });
});
