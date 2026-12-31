import { describe, expect, it } from "vitest";
import { type QuizQuestion, validateQuestion } from "../src/rag/quiz.js";

const good: QuizQuestion = { prompt: "Capital of France?", options: ["Paris", "Rome", "Oslo", "Bern"], answer: 0 };
const withOptions = (...options: string[]) => ({ ...good, options }) as QuizQuestion;
const withAnswer = (answer: number) => ({ ...good, answer }) as QuizQuestion;

describe("validateQuestion", () => {
  it("accepts a good question, with any answer from 0 to 3", () => {
    for (const a of [0, 1, 2, 3]) expect(validateQuestion(withAnswer(a))).toBe(true);
  });

  it("rejects an answer outside 0 to 3 or not whole", () => {
    for (const a of [-1, 4, 1.5, NaN]) expect(validateQuestion(withAnswer(a))).toBe(false);
  });

  it("rejects an empty or blank prompt", () => {
    expect(validateQuestion({ ...good, prompt: "" })).toBe(false);
    expect(validateQuestion({ ...good, prompt: " \n " })).toBe(false);
  });

  it("rejects a blank option", () => {
    expect(validateQuestion(withOptions("Paris", "Rome", "  ", "Bern"))).toBe(false);
  });

  it("rejects repeated options, ignoring case and spacing", () => {
    expect(validateQuestion(withOptions("Paris", "Rome", " paris ", "Bern"))).toBe(false);
    expect(validateQuestion(withOptions("New York", "Rome", "new  york", "Bern"))).toBe(false);
  });

  it("rejects anything but 4 options", () => {
    expect(validateQuestion(withOptions("Paris", "Rome", "Oslo"))).toBe(false);
    expect(validateQuestion(withOptions("Paris", "Rome", "Oslo", "Bern", "Kyiv"))).toBe(false);
  });
});
