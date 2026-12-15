import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Equivalent of `--env-file=.env` for the test workers (missing file is fine in CI).
const dotenv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    env: dotenv as Record<string, string>,
    // Tests share one real database: run files one at a time.
    fileParallelism: false,
  },
});
