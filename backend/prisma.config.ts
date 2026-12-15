import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Prisma 7 does not read .env by itself; load it when present (CI/hosts set real env vars).
if (existsSync(".env")) process.loadEnvFile(".env");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Migrations and other CLI commands use the direct/session connection (DIRECT_URL).
  // Read leniently so `prisma generate` (postinstall) works without a database configured.
  datasource: { url: process.env.DIRECT_URL },
});
