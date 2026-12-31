import { describe, expect, it } from "vitest";
import { isDuplicate, type QuizQuestion } from "../src/rag/quiz.js";

const ask = (prompt: string): QuizQuestion => ({ prompt, options: ["a", "b", "c", "d"], answer: 0 });
const A = ask("How many eggs can a queen lay?");
const B = ask("Where do drones go in autumn?");
const NEW = ask("What is a queen's daily output?");

// 2-number vectors you can draw on paper: [1, 0] points right, [0, 1] points up.
describe("isDuplicate", () => {
  it("is false when nothing has been kept yet", () => {
    expect(isDuplicate(NEW, [1, 0], [], [], 0.9)).toBe(false);
  });

  it("catches the same wording, ignoring case and spacing, whatever the vectors say", () => {
    expect(isDuplicate(ask("  how many EGGS can a queen lay? "), [0, 1], [A], [[1, 0]], 0.9)).toBe(true);
  });

  it("catches different wording with nearly the same direction (similarity about 0.995)", () => {
    expect(isDuplicate(NEW, [1, 0.1], [A], [[1, 0]], 0.9)).toBe(true);
  });

  it("allows a different question (similarity 0)", () => {
    expect(isDuplicate(NEW, [0, 1], [A], [[1, 0]], 0.9)).toBe(false);
  });

  it("compares with every kept question, not just the first", () => {
    expect(isDuplicate(NEW, [0, 1], [A, B], [[1, 0], [0, 1]], 0.9)).toBe(true);
  });

  it("divides by the lengths: long vectors pointing different ways are not duplicates (0.707)", () => {
    expect(isDuplicate(NEW, [10, 10], [A], [[10, 0]], 0.9)).toBe(false);
  });

  it("divides by the lengths: a short vector pointing the same way is a duplicate (1)", () => {
    expect(isDuplicate(NEW, [0.1, 0], [A], [[5, 0]], 0.9)).toBe(true);
  });

  it("uses the threshold it is given, and counts reaching it exactly", () => {
    // [3, 4] against [1, 0] is exactly 3/5 = 0.6
    expect(isDuplicate(NEW, [3, 4], [A], [[1, 0]], 0.6)).toBe(true);
    expect(isDuplicate(NEW, [3, 4], [A], [[1, 0]], 0.61)).toBe(false);
  });
});
