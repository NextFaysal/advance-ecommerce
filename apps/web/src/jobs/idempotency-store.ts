/**
 * Durable job idempotency + dead-letter stores — F3a (audit
 * 2026-12-07), over the JobIdempotency / JobDeadLetter tables
 * (migration 20261207_job_idempotency).
 *
 * Until this module existed, the production worker assembly
 * (worker-deps.ts) provided NEITHER store, so createWorkers()
 * defaulted to the in-memory implementations in handlers.ts: every
 * record vanished on worker restart and no record was shared between
 * worker processes, so BullMQ redeliveries after a restart (or on a
 * second worker host) re-ran sends that had already happened.
 *
 * PrismaIdempotencyStore implements the claim-first contract from
 * handlers.ts (claim / complete / release):
 *  - claim() inserts the key as "processing" with an expiry of
 *    IDEMPOTENCY_CLAIM_TTL_MS. The insert's primary-key constraint IS
 *    the atomic test-and-set — exactly one concurrent claimant wins.
 *  - An existing "done" row inside its retention window answers
 *    "done"; a live "processing" row answers "busy"; an EXPIRED row
 *    (owner crashed mid-work) is taken over with a guarded
 *    updateMany, so exactly one reclaimer wins that race too.
 *  - complete() upserts the row to "done" with a retention expiry;
 *    release() deletes the row only while it is still "processing"
 *    (a completed record is never released back into circulation).
 *
 * PrismaDeadLetterSink is the durable DeadLetterSink: exhausted jobs
 * land in JobDeadLetter (ids / refs / error codes only — the
 * DeadLetterEntry contract) instead of a process-local array nobody
 * reads after a restart.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  IDEMPOTENCY_CLAIM_TTL_MS,
  type DeadLetterEntry,
  type DeadLetterSink,
  type IdempotencyClaim,
  type IdempotencyStore,
} from "./handlers";

/** How long a completed key keeps answering "done". A week covers
 *  every realistic redelivery window (BullMQ retries, manual admin
 *  replays) without growing the table unboundedly; the expiresAt
 *  index supports a future sweep of expired rows. */
export const IDEMPOTENCY_DONE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export class PrismaIdempotencyStore implements IdempotencyStore {
  async claim(key: string): Promise<IdempotencyClaim> {
    const now = new Date();
    try {
      await prisma.jobIdempotency.create({
        data: {
          key,
          state: "processing",
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_CLAIM_TTL_MS),
        },
      });
      return "claimed";
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    const row = await prisma.jobIdempotency.findUnique({ where: { key } });
    if (row === null) {
      // The row vanished between the failed insert and this read (a
      // concurrent release). One retry of the insert decides it.
      try {
        await prisma.jobIdempotency.create({
          data: {
            key,
            state: "processing",
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_CLAIM_TTL_MS),
          },
        });
        return "claimed";
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return "busy";
      }
    }
    if (row.expiresAt > now) {
      return row.state === "done" ? "done" : "busy";
    }
    // Expired (crashed claim, or a done record past retention):
    // take over atomically — the guarded update matches only while
    // the row still carries the expired timestamp we read.
    const taken = await prisma.jobIdempotency.updateMany({
      where: { key, expiresAt: { lte: now } },
      data: {
        state: "processing",
        expiresAt: new Date(now.getTime() + IDEMPOTENCY_CLAIM_TTL_MS),
      },
    });
    return taken.count === 1 ? "claimed" : "busy";
  }

  async complete(key: string): Promise<void> {
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_DONE_RETENTION_MS);
    await prisma.jobIdempotency.upsert({
      where: { key },
      create: { key, state: "done", expiresAt },
      update: { state: "done", expiresAt },
    });
  }

  async release(key: string): Promise<void> {
    await prisma.jobIdempotency.deleteMany({
      where: { key, state: "processing" },
    });
  }
}

export class PrismaDeadLetterSink implements DeadLetterSink {
  async record(entry: DeadLetterEntry): Promise<void> {
    await prisma.jobDeadLetter.create({
      data: {
        queue: entry.queue,
        jobId: entry.jobId,
        idempotencyKey: entry.idempotencyKey,
        errorCode: entry.errorCode,
        attempts: entry.attempts,
        payloadRef: entry.payloadRef,
      },
    });
  }
}

/**
 * Shared instance for one-off claim users outside the handler
 * envelope (the automation effect executor's per-effect SMS claim in
 * src/automation/effects.ts). The worker assembly wires its own
 * instances into createWorkers via worker-deps.ts.
 */
export const prismaIdempotencyStore: IdempotencyStore = new PrismaIdempotencyStore();
