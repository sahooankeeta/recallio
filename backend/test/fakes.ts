import type { AuthUser, AuthVerifier, LLM, Storage } from "../src/types.js";

/** Accepts tokens registered with `issue()`; everything else is rejected. */
export class FakeAuth implements AuthVerifier {
  private readonly tokens = new Map<string, AuthUser>();

  issue(user: AuthUser): string {
    const token = `fake-token-${user.id}`;
    this.tokens.set(token, user);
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
