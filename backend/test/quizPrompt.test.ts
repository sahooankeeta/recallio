import { describe, expect, it } from "vitest";
import { buildQuizPrompt } from "../src/rag/quiz.js";

// These check that each instruction is present, not how it is worded. Whether the prompt
// is any good only shows when you read real questions from Gemini.
const chunks = [
  { pageStart: 4, text: "Honey bees dance to share where flowers are." },
  { pageStart: 9, text: "A queen can lay 2000 eggs a day." },
];
const build = (avoid: string[] = [], topic: string | null = null) => buildQuizPrompt(chunks, 7, avoid, topic);

describe("buildQuizPrompt", () => {
  it("asks for n questions", () => {
    expect(build()).toMatch(/\b7\b/);
  });

  it("includes every chunk, numbered from 1 in order", () => {
    const p = build();
    expect(p).toMatch(/\[1\]\s*Honey bees dance to share where flowers are\./);
    expect(p).toMatch(/\[2\]\s*A queen can lay 2000 eggs a day\./);
  });

  it("grounds the questions: use only the given text", () => {
    expect(build()).toMatch(/\bonly\b/i);
  });

  it("asks for a word-for-word quote", () => {
    expect(build()).toMatch(/\bquote\b/i);
    expect(build()).toMatch(/verbatim|word[- ]for[- ]word|exact(ly)?\b/i);
  });

  it("explains `source` and the wrong options", () => {
    expect(build()).toMatch(/\bsource\b/i);
    expect(build()).toMatch(/plausible|believable|distractor/i);
  });

  it("says `answer` counts from 0", () => {
    expect(build()).toMatch(/\banswer\b/i);
    expect(build()).toMatch(/\b0\b|\bzero\b/i);
  });

  it("lists the questions to avoid, and nothing extra when there are none", () => {
    const avoid = ["How do bees talk?", "Who lays eggs?"];
    const p = build(avoid);
    for (const q of avoid) expect(p).toContain(q);
    expect(p).toMatch(/repeat|rephrase|avoid/i);
    expect(build().length).toBeLessThan(p.length);
  });

  it("mentions the topic only when there is one", () => {
    expect(build([], "pollination")).toContain("pollination");
    expect(build()).not.toMatch(/\bnull\b|\bundefined\b/);
  });
});
