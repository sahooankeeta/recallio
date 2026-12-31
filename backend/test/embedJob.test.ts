import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/db.js";
import { LLMError } from "../src/llm.js";
import { embedBatchSize, runEmbedding } from "../src/rag/embedJob.js";
import { findUnembedded, insertChunks } from "../src/rag/vectors.js";
import { beforeEmbed, FakeLLM } from "./fakes.js";
import { createTestUser } from "./helpers.js";
import { depsFor } from "./quizSetup.js";

/** A document whose text is ready and whose `n` chunks still have no vectors. */
async function seedUnembedded(n: number): Promise<string> {
  const user = await createTestUser();
  const id = randomUUID();
  await prisma.document.create({
    data: {
      id,
      userId: user.id,
      name: "n.pdf",
      fingerprint: id,
      storagePath: `${user.id}/${id}.pdf`,
      sizeBytes: 1,
      status: "ready",
      embedStatus: "running",
      chunksTotal: n,
    },
  });
  const drafts = Array.from({ length: n }, (_, i) => ({ index: i, pageStart: 1, pageEnd: 1, text: `Chunk ${i}` }));
  await insertChunks(prisma, id, drafts);
  return id;
}

const load = (id: string) => prisma.document.findUniqueOrThrow({ where: { id } });

describe("embedding job", () => {
  it("embedBatchSize is a quarter of the chunks, between 10 and 100", () => {
    expect([1, 40, 80, 400, 1000].map(embedBatchSize)).toEqual([10, 10, 20, 100, 100]);
  });

  it("reports progress batch by batch", async () => {
    const id = await seedUnembedded(25);
    const seen: number[] = [];
    const llm = beforeEmbed(new FakeLLM(), async () => {
      seen.push((await load(id)).chunksEmbedded);
    });
    await runEmbedding(id, depsFor(llm));
    expect(seen).toEqual([0, 10, 20]);
    expect(await load(id)).toMatchObject({ embedStatus: "ready", chunksEmbedded: 25 });
    expect(await findUnembedded(prisma, id)).toHaveLength(0);
  });

  it("keeps finished batches on failure and a rerun embeds only the rest", async () => {
    const id = await seedUnembedded(25);
    const failing = beforeEmbed(new FakeLLM(), async (call) => {
      if (call === 1) throw new LLMError("boom");
    });
    await runEmbedding(id, depsFor(failing));
    expect(await load(id)).toMatchObject({ status: "ready", embedStatus: "failed", chunksEmbedded: 10 });

    const llm = new FakeLLM();
    await runEmbedding(id, depsFor(llm));
    expect(llm.embedCalls.flatMap((c) => c.texts)).toEqual(Array.from({ length: 15 }, (_, i) => `Chunk ${i + 10}`));
    expect(await load(id)).toMatchObject({ embedStatus: "ready", chunksEmbedded: 25 });
  });

  it("waits out a temporary limit and carries on", async () => {
    const id = await seedUnembedded(25);
    const llm = beforeEmbed(new FakeLLM(), async (call) => {
      if (call === 1 || call === 2) throw new LLMError("quota", true);
    });
    await runEmbedding(id, depsFor(llm), 0);
    expect(await load(id)).toMatchObject({ embedStatus: "ready", chunksEmbedded: 25 });
  });

  it("gives up on a limit that doesn't clear", async () => {
    const id = await seedUnembedded(5);
    let calls = 0;
    const llm = beforeEmbed(new FakeLLM(), async () => {
      calls++;
      throw new LLMError("quota", true);
    });
    await runEmbedding(id, depsFor(llm), 0);
    expect(calls).toBe(4); // the first try and three more
    expect(await load(id)).toMatchObject({ status: "ready", embedStatus: "failed" });
  });

  it("ends quietly when the document is deleted mid-job", async () => {
    const id = await seedUnembedded(3);
    const llm = beforeEmbed(new FakeLLM(), async () => {
      await prisma.document.delete({ where: { id } });
    });
    await expect(runEmbedding(id, depsFor(llm))).resolves.toBeUndefined();
  });
});
