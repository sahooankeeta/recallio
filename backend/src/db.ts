import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "./env.js";
import { PrismaClient } from "./generated/prisma/client.js";

// Prisma 7 talks to Postgres through a driver adapter; the runtime uses DATABASE_URL
// (migrations use DIRECT_URL via prisma.config.ts).
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
});

export type { PrismaClient };
