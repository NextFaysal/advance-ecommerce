import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// On Vercel + Neon, the platform injects POSTGRES_PRISMA_URL — the pooled
// connection string WITH ?pgbouncer=true, which Prisma needs to disable
// prepared statements against Neon's transaction-mode pooler. The plain
// pooled DATABASE_URL makes multi-statement queries fail with
// "prepared statement does not exist". Prefer the Prisma-tuned URL when
// present; local/dev keeps using DATABASE_URL.
const datasourceUrl = process.env["POSTGRES_PRISMA_URL"] ?? process.env["DATABASE_URL"];

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(datasourceUrl ? { datasources: { db: { url: datasourceUrl } } } : {}),
    // Live incident 2026-12-19: order create died with P2028 —
    // Prisma's default interactive-transaction timeout is 5s, and
    // with a cross-region database (function US, DB far away) the
    // order transaction's sequential queries passed 5.2s, so every
    // checkout rolled back. 30s timeout / 15s maxWait globally;
    // region alignment is still the real speed fix.
    transactionOptions: { maxWait: 15_000, timeout: 30_000 },
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
