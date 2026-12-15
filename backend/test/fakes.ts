import type { AuthUser, AuthVerifier } from "../src/auth.js";
import type { Storage } from "../src/storage.js";
import type { LLM } from "../src/types.js";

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

/** Minimal stub; grows with the LLM port in Task 5. */
export class FakeLLM implements LLM {}
