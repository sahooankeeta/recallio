import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { LLMError } from "../src/llm.js";
import { loadingCount, parseQuestions, planBatches, sampleEvenly, splitSections, toPublic, type QuizQuestion } from "../src/rag/quiz.js";
import { continueQuizJob, runQuizJob } from "../src/rag/quizJob.js";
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

  it("loadingCount is the size of the batch being generated", () => {
    expect(loadingCount("generating", [3, 5, 2], 0, 10, 0)).toBe(3);
    expect(loadingCount("generating", [3, 5, 2], 1, 10, 3)).toBe(5);
    expect(loadingCount("generating", [3, 2], 2, 5, 4)).toBe(1); // top-up
    expect(loadingCount("paused", [3, 5, 2], 2, 10, 8)).toBe(0);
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

  it("toPublic has exactly the public keys", () => {
    const full = {
      prompt: "p",
      options: ["a", "b", "c", "d"],
      answer: 2,
      internal: "secret",
    } satisfies QuizQuestion & { internal: string };
    expect(Object.keys(toPublic(full)).sort()).toEqual(["answer", "options", "prompt"]);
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
    expect((d.quizQuestions as QuizQuestion[])[0]).toEqual(q("Q1"));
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

  it("keeps questions, checking only their wording, when they can't be embedded", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM(
      [{ questions: [q("Q1"), q("Q2"), q("Q3")] }, { questions: [q("  q1 "), q("Q4")] }, { questions: [q("Q5")] }],
      () => {
        throw new LLMError("quota", true);
      },
    );
    await runQuizJob(id, 5, null, depsFor(llm));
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

describe("one batch ahead (10 questions: 3 + 5 + 2)", () => {
  const range = (from: number, to: number) =>
    ({ questions: Array.from({ length: to - from + 1 }, (_, i) => q(`Q${from + i}`)) });
  const A = range(1, 3);
  const B = range(4, 8);
  const C = range(9, 10);
  const prompts = (d: { quizQuestions: unknown }) => (d.quizQuestions as QuizQuestion[]).map((x) => x.prompt);

  it("pauses one batch ahead, then continues", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([A, B, C], distinctEmbeddings());
    await runQuizJob(id, 10, null, depsFor(llm));
    expect(llm.prompts).toHaveLength(2);
    expect(await state(id)).toMatchObject({ quizStatus: "paused", quizBatchesDone: 2, quizBatchStart: 3 });

    await continueQuizJob(id, depsFor(llm));
    expect(llm.prompts).toHaveLength(3);
    const d = await state(id);
    expect(d).toMatchObject({ quizStatus: "ready", quizBatchStart: 8 });
    expect(prompts(d)).toEqual(range(1, 10).questions.map((x) => x.prompt));
  });

  it("an empty batch is skipped to stay one ahead", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([{ questions: [] }, B, C, A], distinctEmbeddings());
    await runQuizJob(id, 10, null, depsFor(llm));
    const d = await state(id);
    expect(d.quizStatus).toBe("ready");
    expect(d.quizBatchStart).toBe(5);
    expect(prompts(d)).toHaveLength(10); // C was the last batch, so the top-up ran too
  });

  it("a later batch drops duplicates of earlier questions", async () => {
    const id = await seedDoc();
    // One direction per meaning: the rewording shares Q1's.
    const seen = new Map<string, number>();
    const embed = (texts: string[]) =>
      texts.map((text) => {
        const key = text.replace("Q1 reworded", "Q1");
        if (!seen.has(key)) seen.set(key, seen.size);
        return Array.from({ length: 768 }, (_, i) => (i === seen.get(key) ? 1 : 0));
      });
    const llm = new FakeLLM([A, B, { questions: [q("Q1 reworded"), q("Q10")] }, { questions: [] }], embed);
    await runQuizJob(id, 10, null, depsFor(llm));
    await continueQuizJob(id, depsFor(llm));
    const d = await state(id);
    expect(prompts(d)).toContain("Q10");
    expect(prompts(d)).not.toContain("Q1 reworded");
  });

  it("keeps the questions so far when every later model call fails", async () => {
    const id = await seedDoc();
    await runQuizJob(id, 10, null, depsFor(new FakeLLM([A, B], distinctEmbeddings())));
    await continueQuizJob(id, depsFor(new FakeLLM(() => new Error("boom"))));
    const d = await state(id);
    expect(d).toMatchObject({ quizStatus: "ready", quizError: null });
    expect(prompts(d)).toHaveLength(8);
  });

  it("keeps the questions so far when the later job itself breaks", async () => {
    const id = await seedDoc();
    await runQuizJob(id, 10, null, depsFor(new FakeLLM([A, B], distinctEmbeddings())));
    const broken = new Proxy(prisma, {
      get: (target, key) =>
        key === "chunk"
          ? { findMany: async () => { throw new Error("db down"); } }
          : Reflect.get(target, key),
    });
    await continueQuizJob(id, { ...depsFor(new FakeLLM()), prisma: broken });
    const d = await state(id);
    expect(d).toMatchObject({ quizStatus: "ready", quizError: null });
    expect(prompts(d)).toHaveLength(8);
  });
});
