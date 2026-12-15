import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { parseQuestions, planBatches, sampleEvenly, splitSections, toPublic, type QuizQuestion } from "../src/rag/quiz.js";
import { runQuizJob } from "../src/rag/quizJob.js";
import { FakeLLM } from "./fakes.js";
import "./helpers.js";
import { depsFor, q, seedDoc } from "./quizSetup.js";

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

  it("parseQuestions maps page and skips bad source", () => {
    const chunks = [
      { pageStart: 4, text: "first" },
      { pageStart: 7, text: "second" },
    ];
    const out = parseQuestions({ questions: [q("A?", 2), q("B?", 9), { prompt: "bad" }, q("C?", 1)] }, chunks);
    expect(out.map((o) => [o.q.prompt, o.q.page, o.source])).toEqual([
      ["A?", 7, "second"],
      ["C?", 4, "first"],
    ]);
  });

  it("toPublic has exactly the public keys", () => {
    const full: QuizQuestion = {
      prompt: "p",
      options: ["a", "b", "c", "d"],
      answer: 2,
      explanation: "e",
      quote: "secret",
      page: 3,
    };
    expect(Object.keys(toPublic(full)).sort()).toEqual(["answer", "explanation", "options", "page", "prompt"]);
  });
});

async function state(id: string) {
  return prisma.document.findUniqueOrThrow({ where: { id } });
}

describe("runQuizJob", () => {
  it("saves first batch before second", async () => {
    const id = await seedDoc();
    let seen: { n: number; status: string } | null = null;
    const llm = new FakeLLM(async (_p: string, call: number) => {
      if (call === 0) return { questions: [q("Q1"), q("Q2"), q("Q3")] };
      const d = await state(id);
      seen = { n: (d.quizQuestions as unknown[]).length, status: d.quizStatus };
      return { questions: [q("Q4"), q("Q5")] };
    });
    // FakeLLM returns the (possibly promise) value as-is; await it through generateJson.
    await runQuizJob(id, 5, null, depsFor(llm));
    expect(seen).toEqual({ n: 3, status: "generating" });
    const d = await state(id);
    expect(d.quizStatus).toBe("ready");
    expect(d.quizQuestions as unknown[]).toHaveLength(5);
    expect((d.quizQuestions as QuizQuestion[])[0]?.quote).toBe("quote");
  });

  it("drops duplicate and tops up once", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM((_p, call) => {
      if (call === 0) return { questions: [q("Q1"), q("Q2"), q("Q3")] };
      if (call === 1) return { questions: [q("  q1 "), q("Q4")] };
      return { questions: [q("Q5")] };
    });
    await runQuizJob(id, 5, null, depsFor(llm));
    expect(llm.prompts.length).toBeLessThanOrEqual(3);
    const d = await state(id);
    expect(d.quizStatus).toBe("ready");
    expect((d.quizQuestions as QuizQuestion[]).map((x) => x.prompt)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q5"]);
  });

  it("batch error keeps earlier questions", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM((_p, call) =>
      call === 0 ? { questions: [q("Q1"), q("Q2"), q("Q3")] } : new Error("boom"),
    );
    await runQuizJob(id, 5, null, depsFor(llm));
    const d = await state(id);
    expect(d.quizStatus).toBe("ready");
    expect(d.quizQuestions as unknown[]).toHaveLength(3);
  });

  it("all invalid gives failed with message", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM(() => ({ questions: [{ prompt: "no options" }] }));
    await runQuizJob(id, 5, null, depsFor(llm));
    const d = await state(id);
    expect(d.quizStatus).toBe("failed");
    expect(d.quizError).toBe("Couldn't generate questions from this document. Try again.");
  });

  it("rerun resets stale questions and fails cleanly", async () => {
    const id = await seedDoc();
    await prisma.document.update({
      where: { id },
      data: { quizStatus: "ready", quizQuestions: [{ prompt: "old" }] },
    });
    const llm = new FakeLLM(() => new Error("boom"));
    await runQuizJob(id, 5, null, depsFor(llm));
    const d = await state(id);
    expect(d.quizStatus).toBe("failed");
    expect(d.quizQuestions as unknown[]).toHaveLength(0);
  });
});
