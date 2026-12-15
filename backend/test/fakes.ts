import type { AuthUser, AuthVerifier } from "../src/auth.js";
import type { LLM, Storage } from "../src/types.js";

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

/** Minimal stub; grows with the Storage port in Task 3. */
export class FakeStorage implements Storage {}

/** Minimal stub; grows with the LLM port in Task 5. */
export class FakeLLM implements LLM {}
