import { describe, expect, it } from "vitest";
import { type AskResult, askDocument, NOT_FOUND_ANSWER, pageLabel, resolveCitations } from "../src/rag/ask.js";
import type { RetrievedChunk } from "../src/rag/retrieval.js";
import { FakeLLM } from "./fakes.js";
import "./helpers.js";
import { depsFor, farEmbeddings, nearEmbeddings, seedDoc } from "./quizSetup.js";

const chunk = (id: number, pageStart: number, pageEnd = pageStart): RetrievedChunk => ({
  id,
  index: id,
  pageStart,
  pageEnd,
  text: `text ${id}`,
  distance: 0.1,
});
const chunks = [chunk(1, 2), chunk(2, 5, 6), chunk(3, 9)];
const ids = (r: AskResult) => r.sources.map((s) => s.id);

describe("resolveCitations", () => {
  it.each([
    ["Bees dance [p. 2].", "Bees dance [p. 2].", [1]],
    ["Both [p. 9] and [p. 2].", "Both [p. 9] and [p. 2].", [1, 3]], // sources keep search order
    ["Spans [p. 5-6].", "Spans [p. 5-6].", [2]],
    ["Inside a span [p. 6].", "Inside a span [p. 6].", [2]],
    ["Invented [p. 99].", "Invented.", []],
    ["Mixed [p. 2, p. 99].", "Mixed [p. 2].", [1]],
    ["Plural [pp. 2, 9].", "Plural [pp. 2, 9].", [1, 3]], // all real: left as written
    ["No citation [note].", "No citation [note].", []],
  ])("%s", (input, answer, expected) => {
    const r = resolveCitations(input, chunks);
    expect(r.answer).toBe(answer);
    expect(ids(r)).toEqual(expected);
  });
});

describe("pageLabel", () => {
  it("labels one page or a range", () => {
    expect(pageLabel(chunk(1, 3))).toBe("p. 3");
    expect(pageLabel(chunk(1, 3, 4))).toBe("p. 3-4");
  });
});

describe("askDocument", () => {
  it("answers from the chunks it found", async () => {
    const llm = new FakeLLM([{ answer: "Topic 2 [p. 3]." }], nearEmbeddings);
    const r = await askDocument(await seedDoc(), "What is topic 2?", depsFor(llm));
    expect(r.answer).toBe("Topic 2 [p. 3].");
    expect(r.sources.map((s) => s.pageStart)).toEqual([3]);
    expect(llm.embedCalls).toEqual([{ texts: ["What is topic 2?"], task: "query" }]);
    expect(llm.prompts[0]).toContain("What is topic 2?");
    expect(llm.prompts[0]).toContain("[p. 3] Chunk number 2");
  });

  it("says so, without an answer call, when nothing is close", async () => {
    const llm = new FakeLLM([], farEmbeddings);
    expect(await askDocument(await seedDoc(), "Cooking?", depsFor(llm))).toEqual({
      answer: NOT_FOUND_ANSWER,
      sources: [],
    });
    expect(llm.prompts).toHaveLength(0);
  });

  it.each([{}, { answer: "  " }, { answer: 7 }, null])("a blank answer is a temporary error: %j", async (reply) => {
    await expect(
      askDocument(await seedDoc(), "Q?", depsFor(new FakeLLM([reply], nearEmbeddings))),
    ).rejects.toMatchObject({ name: "LLMError", temporary: true });
  });
});
