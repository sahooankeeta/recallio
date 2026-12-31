import { GoogleGenAI } from "@google/genai";
import { env } from "./env.js";

/** Port for the language model: structured generation and embeddings. */
export interface LLM {
  generateJson<T = unknown>(prompt: string, schema: object): Promise<T>;
  /** One `EMBED_DIM`-length vector per text, in order. */
  embed(texts: string[], task: "document" | "query"): Promise<number[][]>;
}

export class LLMError extends Error {
  constructor(
    message: string,
    /** Busy, rate-limited or unreachable: the same request may work in a minute. */
    readonly temporary = false,
  ) {
    super(message);
    this.name = "LLMError";
  }
}

/** Allows at most `rpm` acquisitions per rolling 60 s window, served in order. */
export class RateLimiter {
  private readonly stamps: number[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly rpm: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  acquire(): Promise<void> {
    const turn = this.tail.then(() => this.take());
    this.tail = turn.catch(() => {});
    return turn;
  }

  private async take(): Promise<void> {
    const windowMs = 60_000;
    for (;;) {
      const t = this.now();
      while (this.stamps.length > 0 && t - this.stamps[0]! >= windowMs) this.stamps.shift();
      if (this.stamps.length < this.rpm) {
        this.stamps.push(t);
        return;
      }
      await this.sleep(this.stamps[0]! + windowMs - t);
    }
  }
}

/** The slice of `GoogleGenAI` we use; tests inject a fake. */
export interface GeminiClient {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config?: Record<string, unknown>;
    }): Promise<{ text?: string }>;
    embedContent(params: {
      model: string;
      contents: string[];
      config?: Record<string, unknown>;
    }): Promise<{ embeddings?: Array<{ values?: number[] }> }>;
  };
}

export interface GeminiLLMOptions {
  apiKey: string;
  model: string;
  fallbackModels: string[];
  embedModel: string;
  embedDim: number;
  limiter: RateLimiter;
  client?: GeminiClient;
  retryDelayMs?: number;
}

const EMBED_BATCH = 100;
const REQUEST_TIMEOUT_MS = 60_000;

type Outcome = "retry" | "next" | "fatal";

function classify(err: unknown): Outcome {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number") {
    if (status === 429 || status === 503) return "retry";
    if (status === 404) return "next";
    return "fatal";
  }
  // No HTTP status: timeout, abort or network failure.
  return "retry";
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class GeminiLLM implements LLM {
  private readonly client: GeminiClient;
  private readonly retryDelayMs: number;

  constructor(private readonly opts: GeminiLLMOptions) {
    this.retryDelayMs = opts.retryDelayMs ?? 2000;
    this.client =
      opts.client ??
      (new GoogleGenAI({
        apiKey: opts.apiKey,
        httpOptions: { timeout: REQUEST_TIMEOUT_MS },
      }) as unknown as GeminiClient);
  }

  async generateJson<T = unknown>(prompt: string, schema: object): Promise<T> {
    const response = await this.withFallback(this.opts.model, (model) =>
      this.client.models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: "application/json", responseSchema: schema },
      }),
    );
    const text = response.text;
    if (!text) throw new LLMError("Gemini returned an empty or blocked response");
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LLMError("Gemini returned invalid JSON");
    }
  }

  async embed(texts: string[], task: "document" | "query"): Promise<number[][]> {
    const taskType = task === "document" ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY";
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const response = await this.withFallback(this.opts.embedModel, (model) =>
        this.client.models.embedContent({
          model,
          contents: batch,
          config: { outputDimensionality: this.opts.embedDim, taskType },
        }),
        true,
      );
      const vectors = (response.embeddings ?? []).map((e) => e.values);
      if (vectors.length !== batch.length) {
        throw new LLMError(`Gemini returned ${vectors.length} embeddings for ${batch.length} texts`);
      }
      for (const v of vectors) {
        if (!v || v.length !== this.opts.embedDim) {
          throw new LLMError(`Gemini embedding has wrong dimension (expected ${this.opts.embedDim})`);
        }
        out.push(v);
      }
    }
    return out;
  }

  /**
   * Runs `call` against `primary` then the fallback models. 429/503/timeout: one retry on the
   * same model after `retryDelayMs`, then the next model. 404: next model. Anything else throws.
   * Embeddings use a single model (no fallbacks): vectors from different models are not comparable.
   */
  private async withFallback<R>(
    primary: string,
    call: (model: string) => Promise<R>,
    singleModel = false,
  ): Promise<R> {
    const models = singleModel ? [primary] : [primary, ...this.opts.fallbackModels];
    const failures: string[] = [];
    let temporary = false;
    for (const model of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        await this.opts.limiter.acquire();
        try {
          return await call(model);
        } catch (err) {
          const outcome = classify(err);
          if (outcome === "fatal") throw new LLMError(`Gemini request failed: ${describe(err)}`);
          failures.push(`${model}: ${describe(err)}`);
          if (outcome === "retry") temporary = true;
          if (outcome === "next") break;
          if (attempt === 0 && this.retryDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
          }
        }
      }
    }
    throw new LLMError(`Gemini: no model answered (${failures.join("; ")})`, temporary);
  }
}

export function createLLM(): GeminiLLM {
  return new GeminiLLM({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL,
    fallbackModels: env.GEMINI_FALLBACK_MODELS,
    embedModel: env.GEMINI_EMBED_MODEL,
    embedDim: env.EMBED_DIM,
    limiter: new RateLimiter(env.GEMINI_RPM),
  });
}
