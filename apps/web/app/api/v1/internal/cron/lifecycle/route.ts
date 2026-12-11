// Internal cron — CRM programme W6 lifecycle fallback.
//
// Vercel-only installs have no Redis/BullMQ worker, so event rules
// cannot fire and nothing ran the birthday job or due campaigns.
// vercel.json schedules this endpoint daily (03:00 UTC = 09:00
// Asia/Dhaka); runLifecycleSweeps() internally runs the lifecycle
// sweeps + runBirthdayJob() + processDueCampaigns() with a time
// budget and returns an honest per-part summary.
//
// AUTH: CRON_SECRET env. Vercel Cron sends
// `Authorization: Bearer <CRON_SECRET>` automatically when the env
// var is set; external schedulers may send the same header or
// `x-cron-secret`. FAIL-CLOSED: with CRON_SECRET unset the endpoint
// refuses every call (503) — there is no unauthenticated mode,
// because this endpoint sends real messages. (The keep-warm probe
// is unauthenticated by design; it exposes and changes nothing.
// This one is the opposite.) Admins without a cron secret use the
// automation page's "Run now" button instead.
//
// Hobby-plan note: Vercel Hobby cron jobs run at most once per day
// and may fire anywhere within the scheduled hour — that is exactly
// this schedule; more frequent sweeps need a Pro plan or an
// external scheduler hitting this endpoint with the secret.
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runLifecycleSweeps } from "@/automation/lifecycle";

export const dynamic = "force-dynamic";
// Sweeps send real messages in bounded batches; give the function
// room beyond the default while runLifecycleSweeps' own 50s budget
// stops between recipients.
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" } as const;

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function handle(req: Request): Promise<NextResponse> {
  const expected = process.env.CRON_SECRET ?? "";
  if (expected === "") {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "CRON_SECRET_NOT_SET",
          message:
            "CRON_SECRET is not set on this install, so the lifecycle cron refuses to run. Set CRON_SECRET in the deployment environment (Vercel sends it as a Bearer token automatically).",
        },
      },
      { status: 503, headers: NO_STORE },
    );
  }
  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ")
    ? auth.slice("Bearer ".length)
    : (req.headers.get("x-cron-secret") ?? "");
  if (provided === "" || !secretMatches(provided, expected)) {
    return NextResponse.json(
      { ok: false, error: { code: "UNAUTHORIZED", message: "Invalid cron secret." } },
      { status: 401, headers: NO_STORE },
    );
  }
  const summary = await runLifecycleSweeps();
  // Birthday issued-coupon detail can be long; the cron response
  // carries counts, the run logs / birthday status carry detail.
  const { birthday, ...rest } = summary;
  return NextResponse.json(
    {
      ok: true,
      data: {
        ...rest,
        birthday:
          birthday.status === "ran"
            ? { status: "ran" }
            : birthday,
      },
    },
    { status: 200, headers: NO_STORE },
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  return handle(req);
}

export async function POST(req: Request): Promise<NextResponse> {
  return handle(req);
}
