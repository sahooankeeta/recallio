// Supabase Auth on the backend: verify the bearer access token the frontend got from
// supabase-js, and expose the caller as request.user. No users table, no sessions here.
import { fromSupabaseUrl } from "@supabase/server";
import { verifyCredentials } from "@supabase/server/core";
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { Env } from "./env.js";

export type AuthUser = { id: string; email: string };

/** Verifies an access token. Resolves null for any invalid/expired/foreign token (never throws for one). */
export interface AuthVerifier {
  verify(token: string): Promise<AuthUser | null>;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireUser; only read it in routes that use that preHandler. */
    user: AuthUser;
  }
}

type SupabaseAuthEnv = Pick<Env, "SUPABASE_URL" | "SUPABASE_PUBLISHABLE_KEY" | "SUPABASE_SECRET_KEY">;

/**
 * Verifies Supabase Auth access tokens with @supabase/server's verifyCredentials
 * ('user' mode): signature checked against the project's JWKS
 * ({SUPABASE_URL}/auth/v1/.well-known/jwks.json, fetched once and cached), `iss` pinned
 * to this project, `sub` required. Identity comes only from `sub`/`email`, never metadata.
 */
export class SupabaseAuthVerifier implements AuthVerifier {
  private readonly env: { url: string; publishableKeys: Record<string, string>; secretKeys: Record<string, string> };
  private readonly issuer: string;

  constructor(config: SupabaseAuthEnv, options: { issuer?: string } = {}) {
    this.env = {
      url: config.SUPABASE_URL,
      publishableKeys: { default: config.SUPABASE_PUBLISHABLE_KEY },
      secretKeys: { default: config.SUPABASE_SECRET_KEY },
    };
    this.issuer = options.issuer ?? fromSupabaseUrl(config.SUPABASE_URL);
  }

  async verify(token: string): Promise<AuthUser | null> {
    if (!token) return null;
    const { data, error } = await verifyCredentials(
      { token, apikey: null },
      { auth: "user", issuer: this.issuer, env: this.env },
    );
    if (error) {
      // 401s are the caller's fault (bad/expired/foreign token). 5xx means our config or
      // the JWKS fetch is broken: surface it instead of logging everyone out silently.
      if (error.status >= 500) throw error;
      return null;
    }
    const sub = data.jwtClaims?.sub;
    if (typeof sub !== "string" || !sub) return null;
    const email = data.jwtClaims?.email;
    return { id: sub, email: typeof email === "string" ? email : "" };
  }
}

function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer[ ]+(\S+)\s*$/i.exec(header ?? "");
  return match?.[1] ?? null;
}

function unauthorized(reply: FastifyReply) {
  return reply.code(401).header("WWW-Authenticate", "Bearer").send({ detail: "Not authenticated" });
}

/** Fastify preHandler: sets request.user from `Authorization: Bearer <token>`, else 401. */
export function requireUser(auth: AuthVerifier): preHandlerAsyncHookHandler {
  return async function (request: FastifyRequest, reply: FastifyReply) {
    const token = bearerToken(request.headers.authorization);
    const user = token ? await auth.verify(token) : null;
    if (!user) return unauthorized(reply);
    request.user = user;
  };
}
