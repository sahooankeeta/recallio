import type { AuthUser, AuthVerifier } from "../src/auth.js";
import type { Storage } from "../src/storage.js";
import type { LLM } from "../src/llm.js";

/** Accepts tokens minted with `tokenFor()`; everything else is rejected (null). */
export class FakeAuth implements AuthVerifier {
  private readonly tokens = new Map<string, AuthUser>();

  tokenFor(user: AuthUser): string {
    const token = `fake-token-${user.id}`;
    this.tokens.set(token, { id: user.id, email: user.email });
    return token;
  }

  async verify(token: string): Promise<AuthUser | null> {
    return this.tokens.get(token) ?? null;
  }
}

/** In-memory storage. */
export class FakeStorage implements Storage {
  readonly files = new Map<string, Uint8Array>();
  readonly deleted: string[] = [];

  put(path: string, bytes: Uint8Array): void {
    this.files.set(path, bytes);
  }

  async signedDownloadUrl(path: string): Promise<string> {
    return `https://fake.storage/${path}?token=fake`;
  }

  async download(path: string): Promise<Uint8Array> {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`FakeStorage: no such file ${path}`);
    return bytes;
  }

  async delete(path: string): Promise<void> {
    this.deleted.push(path);
    this.files.delete(path);
  }
}

function hashEmbedding(text: string, dim: number): number[] {
  let h = 2166136261;
  return Array.from({ length: dim }, (_, i) => {
    h = Math.imul(h ^ (text.charCodeAt(i % Math.max(text.length, 1)) || 0) ^ i, 16777619);
    return ((h >>> 0) % 2000) / 1000 - 1;
  });
}

type EmbedFn = (texts: string[], task: "document" | "query") => number[][];

/** Scripted LLM: responses are returned in order (Errors are thrown) or computed per call. */
export class FakeLLM implements LLM {
  readonly prompts: string[] = [];
  readonly embedCalls: Array<{ texts: string[]; task: "document" | "query" }> = [];
  private calls = 0;

  constructor(
    private readonly responses: Array<unknown | Error> | ((prompt: string, call: number) => unknown) = [],
    private readonly embedFn: EmbedFn = (texts) => texts.map((t) => hashEmbedding(t, 768)),
  ) {}

  async generateJson<T = unknown>(prompt: string): Promise<T> {
    this.prompts.push(prompt);
    const call = this.calls++;
    let r: unknown;
    if (typeof this.responses === "function") {
      r = this.responses(prompt, call);
    } else {
      if (call >= this.responses.length) {
        throw new Error(`FakeLLM: no scripted response left for call ${call + 1}`);
      }
      r = this.responses[call];
    }
    if (r instanceof Error) throw r;
    return r as T;
  }

  async embed(texts: string[], task: "document" | "query"): Promise<number[][]> {
    this.embedCalls.push({ texts, task });
    return this.embedFn(texts, task);
  }
}

/** Runs `hook` (with the 0-based call number) before each embed call; a throw fails that call. */
export function beforeEmbed(llm: FakeLLM, hook: (call: number) => Promise<void>): FakeLLM {
  const embed = llm.embed.bind(llm);
  let calls = 0;
  llm.embed = async (texts, task) => {
    await hook(calls++);
    return embed(texts, task);
  };
  return llm;
}
