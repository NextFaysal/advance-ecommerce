// Automation lifecycle status + run-now — CRM programme W6.
//
// GET  (automation.view):   ensures the seeded lifecycle rules
//      exist (existing installs get them on first admin load),
//      returns them with last-run stamps + honest infra state
//      (module flag, REDIS_URL presence, CRON_SECRET presence —
//      presence only, never values, and Redis presence does not
//      prove a worker is draining the queue).
// POST (automation.manage): "Run now" — runs the same sweeps the
//      daily cron runs (lifecycle + birthday + due campaigns) and
//      returns the honest per-sweep summary.
//
// Both sit behind the module.automation flag guard like every
// automation route: flag OFF = 403 FEATURE_LOCKED, and the seeded
// rules are not created until the module is unlocked (the cron
// endpoint ensures them too, for birthday/campaign core runs).
import { NextResponse } from "next/server";
import { featureGuardError, requireFeatureAdmin } from "@/automation/guard";
import {
  ensureSeededRules,
  lifecycleInfra,
  runLifecycleSweeps,
} from "@/automation/lifecycle";

export async function GET() {
  const guard = await requireFeatureAdmin("module.automation", "automation.view");
  if (!guard.ok) return NextResponse.json(featureGuardError(guard), { status: guard.status });
  const [seededRules, infra] = await Promise.all([ensureSeededRules(), lifecycleInfra()]);
  return NextResponse.json({
    data: { seededRules, infra },
    meta: { persistence: "database" },
  });
}

export async function POST() {
  const guard = await requireFeatureAdmin("module.automation", "automation.manage");
  if (!guard.ok) return NextResponse.json(featureGuardError(guard), { status: guard.status });
  const summary = await runLifecycleSweeps();
  const { birthday, ...rest } = summary;
  return NextResponse.json({
    data: {
      summary: {
        ...rest,
        birthday: birthday.status === "ran" ? { status: "ran" } : birthday,
      },
    },
    meta: { persistence: "database" },
  });
}
