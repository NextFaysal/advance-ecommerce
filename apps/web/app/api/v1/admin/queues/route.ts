import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { buildQueueCatalogue, getWorkerStatus } from "./catalogue";

// Queue monitor — Agent 55; live status added in the doc-36 A3 wave.
// RBAC: settings.view (reports guard pattern, fail-closed: 401
// without a session, 503 PRISMA_PENDING while session validation
// still needs the generated Prisma client).
//
// The CONFIGURED catalogue (names, purposes, retry policies,
// handlers) is derived from src/jobs/queues.ts + src/jobs/workers.ts.
// The worker status is a LIVE BullMQ probe (see getWorkerStatus in
// ./catalogue): per-queue job counts + worker presence read from
// Redis when REDIS_URL is set and reachable. When Redis cannot be
// read, liveCounts is null and worker.reason says why — counts are
// never invented, and the endpoint still answers 200.

export async function GET() {
  const guard = await requireAdmin("settings.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const worker = await getWorkerStatus();
  const countsByQueue = new Map((worker.liveCounts ?? []).map((c) => [c.queue, c]));
  const queues = buildQueueCatalogue().map((entry) => ({
    ...entry,
    live: countsByQueue.get(entry.queue) ?? null,
  }));

  return NextResponse.json({
    data: {
      worker,
      queues,
    },
    meta: {
      source: worker.redisConnected
        ? "configured-catalogue+live-redis"
        : "configured-catalogue",
      liveCounts: worker.liveCounts,
      checkedAt: worker.checkedAt,
      note: worker.redisConnected
        ? "Queue policies are read from src/jobs contracts; job counts and worker presence are live from BullMQ over Redis (memoized ~12s)."
        : "Queue policies are read from src/jobs contracts. Live job counts are unavailable in this response — see worker.reason / worker.detail; null means unknown, not zero.",
    },
  });
}
