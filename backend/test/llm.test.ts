import { describe, expect, it } from "vitest";
import { GeminiLLM, LLMError, RateLimiter, type GeminiClient } from "../src/llm.js";

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`http ${status}`);
  }
}

function makeClient(
  handler: (model: string, call: number) => unknown,
  embedHandler?: (model: string, call: number) => Error | number[][],
) {
  const calls: string[] = [];
  const embedSizes: number[] = [];
  const embedConfigs: Array<Record<string, unknown> | undefined> = [];
  const client: GeminiClient = {
    models: {
      async generateContent({ model }) {
        calls.push(model);
        const r = handler(model, calls.length);
        if (r instanceof Error) throw r;
        return { text: r as string };
      },
      async embedContent({ model, contents, config }) {
        calls.push(model);
        embedSizes.push(contents.length);
        embedConfigs.push(config);
        const custom = embedHandler?.(model, calls.length);
        if (custom instanceof Error) throw custom;
        if (custom) return { embeddings: custom.map((values) => ({ values })) };
        return { embeddings: contents.map((_, i) => ({ values: Array(4).fill(i) })) };
      },
    },
  };
  return { client, calls, embedSizes, embedConfigs };
}

function llm(client: GeminiClient, fallbackModels = ["fb"], limiter: RateLimiter = new RateLimiter(1000)) {
  return new GeminiLLM({
    apiKey: "k",
    model: "primary",
    fallbackModels,
    embedModel: "emb",
    embedDim: 4,
    limiter,
    client,
    retryDelayMs: 0,
  });
}

describe("RateLimiter", () => {
  it("delays the (rpm+1)th call until 60s after the first", async () => {
    let t = 1000;
    const sleeps: number[] = [];
    const limiter = new RateLimiter(
      2,
      () => t,
      async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    );
    await limiter.acquire();
    t += 5000;
    await limiter.acquire();
    expect(sleeps).toEqual([]);
    await limiter.acquire();
    expect(sleeps).toEqual([55_000]);
    expect(t).toBe(61_000);
  });
});

describe("GeminiLLM", () => {
  it("429 twice then fallback succeeds", async () => {
    const { client, calls } = makeClient((model) => (model === "primary" ? new HttpError(429) : '{"ok":true}'));
    await expect(llm(client).generateJson("p", {})).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["primary", "primary", "fb"]);
  });

  it("404 skips to fallback immediately", async () => {
    const { client, calls } = makeClient((model) => (model === "primary" ? new HttpError(404) : "[]"));
    await llm(client).generateJson("p", {});
    expect(calls).toEqual(["primary", "fb"]);
  });

  it("invalid JSON throws LLMError", async () => {
    const { client, calls } = makeClient(() => "not json");
    await expect(llm(client).generateJson("p", {})).rejects.toBeInstanceOf(LLMError);
    expect(calls).toEqual(["primary"]);
  });

  it("all models busy throws LLMError", async () => {
    const { client, calls } = makeClient(() => new HttpError(503));
    await expect(llm(client).generateJson("p", {})).rejects.toThrow(/no model answered/);
    expect(calls).toEqual(["primary", "primary", "fb", "fb"]);
  });

  it("embed splits 150 texts into 2 requests and keeps order", async () => {
    const { client, embedSizes } = makeClient(() => "");
    const out = await llm(client).embed(Array(150).fill("x"), "document");
    expect(embedSizes).toEqual([100, 50]);
    expect(out).toHaveLength(150);
    expect(out[99]![0]).toBe(99);
    expect(out[100]![0]).toBe(0);
  });

  it("embed retries once on the same model then throws LLMError (no fallback)", async () => {
    const { client, calls } = makeClient(() => "", () => new HttpError(429));
    await expect(llm(client, ["fb"]).embed(["a"], "query")).rejects.toBeInstanceOf(LLMError);
    expect(calls).toEqual(["emb", "emb"]);
  });

  it("marks a busy or rate-limited failure as temporary, a rejected request as not", async () => {
    const limited = llm(makeClient(() => "", () => new HttpError(429)).client);
    await expect(limited.embed(["a"], "document")).rejects.toMatchObject({ temporary: true });
    const rejected = llm(makeClient(() => "", () => new HttpError(400)).client);
    await expect(rejected.embed(["a"], "document")).rejects.toMatchObject({ temporary: false });
  });

  it("400 throws immediately", async () => {
    const { client, calls } = makeClient(() => new HttpError(400));
    await expect(llm(client).generateJson("p", {})).rejects.toBeInstanceOf(LLMError);
    expect(calls).toHaveLength(1);
  });

  it("embed passes taskType and outputDimensionality", async () => {
    const { client, embedConfigs } = makeClient(() => "");
    const l = llm(client);
    await l.embed(["a"], "document");
    await l.embed(["a"], "query");
    expect(embedConfigs).toEqual([
      { outputDimensionality: 4, taskType: "RETRIEVAL_DOCUMENT" },
      { outputDimensionality: 4, taskType: "RETRIEVAL_QUERY" },
    ]);
  });

  it("embed rejects a wrong-length vector", async () => {
    const { client } = makeClient(() => "", () => [[1, 2, 3]]);
    await expect(llm(client).embed(["a"], "query")).rejects.toBeInstanceOf(LLMError);
  });

  it("limiter is acquired once per attempt", async () => {
    const { client } = makeClient((model) => (model === "primary" ? new HttpError(429) : "{}"));
    let acquired = 0;
    const limiter = new RateLimiter(1000);
    const acquire = limiter.acquire.bind(limiter);
    limiter.acquire = () => {
      acquired++;
      return acquire();
    };
    await llm(client, ["fb"], limiter).generateJson("p", {});
    expect(acquired).toBe(3);
  });
});
