import { describe, expect, it, vi } from "vitest";
import { generateQuizBatch } from "../src/rag/quizBatch.js";
import { FakeLLM } from "./fakes.js";
import "./helpers.js";
import { depsFor, seedDoc } from "./quizSetup.js";

vi.mock("../src/rag/retrieval.js", () => ({ searchChunks: vi.fn(async () => []) }));

describe("generateQuizBatch with a topic", () => {
  it("topic not covered fails with topic in message", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([]);
    await expect(
      generateQuizBatch(id, { count: 5, topic: "quantum cooking", batch: 0, have: [] }, depsFor(llm)),
    ).rejects.toThrow('This document doesn\'t seem to cover "quantum cooking"');
    expect(llm.prompts).toHaveLength(0);
    expect(llm.embedCalls[0]?.task).toBe("query");
  });
});
