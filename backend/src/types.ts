// Ports the app depends on. Real implementations and full shapes arrive in later tasks:
// AuthVerifier (Task 2, Supabase Auth), Storage (Task 3, Supabase Storage), LLM (Task 5, Gemini).

export type AuthUser = { id: string; email: string };

/** Verifies a bearer token and returns its user, or null if invalid. */
export interface AuthVerifier {
  verify(token: string): Promise<AuthUser | null>;
}

/** Placeholder until Task 3. */
export interface Storage {}

/** Placeholder until Task 5. */
export interface LLM {}
