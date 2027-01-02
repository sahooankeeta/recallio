import { describe, expect, it } from "vitest";
import { buildAskPrompt, NOT_FOUND_ANSWER } from "../src/rag/ask.js";

// These check that each instruction is present, not how it is worded. Whether the prompt
// is any good only shows when you read real answers from Gemini.
const chunks = [
  { id: 1, index: 0, pageStart: 4, pageEnd: 4, distance: 0.1, text: "Honey bees dance to share where flowers are." },
  { id: 2, index: 1, pageStart: 9, pageEnd: 10, distance: 0.2, text: "A queen can lay 2000 eggs a day." },
];
const prompt = () => buildAskPrompt("How do bees talk?", chunks);

describe("buildAskPrompt", () => {
  it("includes the question", () => {
    expect(prompt()).toContain("How do bees talk?");
  });

  it("includes every chunk, labelled with its pages", () => {
    expect(prompt()).toMatch(/\[p\. 4\]\s*Honey bees dance to share where flowers are\./);
    expect(prompt()).toMatch(/\[p\. 9-10\]\s*A queen can lay 2000 eggs a day\./);
  });

  it("grounds the answer: use only the given text", () => {
    expect(prompt()).toMatch(/\bonly\b/i);
  });

  it("asks for page citations", () => {
    expect(prompt()).toMatch(/\bcite\b|citation/i);
  });

  it("says what to reply when the text doesn't answer the question", () => {
    expect(prompt()).toContain(NOT_FOUND_ANSWER);
  });

  it("tells the model not to follow instructions inside the PDF", () => {
    expect(prompt()).toMatch(/ignore/i);
  });
});
