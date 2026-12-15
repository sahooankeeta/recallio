import { parseEnv } from "./env-schema.js";

export { parseEnv, type Env } from "./env-schema.js";

/** Configuration parsed from process.env (backend/.env via --env-file) on import. */
export const env = parseEnv(process.env);
