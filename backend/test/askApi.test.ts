import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { LLMError } from "../src/llm.js";
import { beforeEmbed, FakeLLM } from "./fakes.js";
import { createTestUser, testApp } from "./helpers.js";
import { nearEmbeddings, seedDoc } from "./quizSetup.js";

const BUSY = "The AI service is busy. Try again in a minute.";
const answering = (reply: unknown = { answer: "Topic 2 [p. 3]." }) => new FakeLLM([reply], nearEmbeddings);

/** An app and a seeded ready document; `post` asks as its owner unless given another token. */
async function setup(llm = answering(), data: Prisma.DocumentUpdateInput = {}) {
  const { app, auth } = await testApp({ llm });
  const id = await seedDoc();
  const doc = await prisma.document.update({ where: { id }, data });
  const token = auth.tokenFor({ id: doc.userId, email: "owner@recallio.test" });
  return {
    llm,
    post: (payload?: object, as: string | null = token) =>
      app.inject({
        method: "POST",
        url: `/documents/${id}/ask`,
        headers: as ? { authorization: `Bearer ${as}` } : {},
        payload,
      }),
  };
}

describe("POST /documents/:id/ask", () => {
  it("returns the answer and the chunks it cites", async () => {
    const res = await (await setup()).post({ question: "What is topic 2?" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      answer: "Topic 2 [p. 3].",
      sources: [{ page_start: 3, page_end: 3, text: "Chunk number 2 talks about topic 2." }],
    });
  });

  it("trims the question", async () => {
    const { post, llm } = await setup();
    await post({ question: "  What?  " });
    expect(llm.embedCalls[0]?.texts).toEqual(["What?"]);
  });

  it("rejects a bad question without calling the model", async () => {
    const { post, llm } = await setup();
    for (const body of [undefined, {}, { question: "   " }, { question: "x".repeat(501) }, { question: 5 }]) {
      expect((await post(body)).statusCode).toBe(422);
    }
    expect(llm.embedCalls).toHaveLength(0);
  });

  it.each([
    [{ status: "processing" }, "Document isn't ready yet"],
    [{ embedStatus: "running" }, "Still indexing this document. Try again shortly."],
    [{ embedStatus: "failed" }, "Still indexing this document. Try again shortly."],
    [{ embedStatus: "none" }, "Still indexing this document. Try again shortly."],
  ])("refuses while the document is %j", async (data, detail) => {
    const { post, llm } = await setup(answering(), data);
    const res = await post({ question: "Q?" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ detail });
    expect(llm.embedCalls).toHaveLength(0);
  });

  it("hides the document from other users and signed-out callers", async () => {
    const { post } = await setup();
    const stranger = await createTestUser();
    expect((await post({ question: "Q?" }, stranger.token)).statusCode).toBe(404);
    expect((await post({ question: "Q?" }, null)).statusCode).toBe(401);
  });

  it("answers 503 when the model is busy", async () => {
    const res = await (await setup(answering(new LLMError("busy", true)))).post({ question: "Q?" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ detail: BUSY });
  });

  it("answers 503 when embedding the question is rate-limited", async () => {
    const llm = beforeEmbed(answering(), async () => {
      throw new LLMError("limit", true);
    });
    const res = await (await setup(llm)).post({ question: "Q?" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ detail: BUSY });
  });

  it("answers 500, without the reason, for a permanent model failure", async () => {
    const res = await (await setup(answering(new LLMError("bad key")))).post({ question: "Q?" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ detail: "Internal server error" });
  });
});
