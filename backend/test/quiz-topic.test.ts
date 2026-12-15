import { describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db.js";
import { runQuizJob } from "../src/rag/quizJob.js";
import { FakeLLM } from "./fakes.js";
import "./helpers.js";
import { depsFor, seedDoc } from "./quizSetup.js";

vi.mock("../src/rag/retrieval.js", () => ({ searchChunks: vi.fn(async () => []) }));

describe("runQuizJob with a topic", () => {
  it("topic not covered fails with topic in message", async () => {
    const id = await seedDoc();
    const llm = new FakeLLM([]);
    await runQuizJob(id, 5, "quantum cooking", depsFor(llm));
    const d = await prisma.document.findUniqueOrThrow({ where: { id } });
    expect(d.quizStatus).toBe("failed");
    expect(d.quizError).toBe('This document doesn\'t seem to cover "quantum cooking"');
    expect(llm.prompts).toHaveLength(0);
    expect(llm.embedCalls[0]?.task).toBe("query");
  });
});
