/**
 * GET /api/v1/admin/team/attendance/me (any signed-in staff)
 *
 * The caller's own attendance state for the dashboard card: today's
 * state (not_checked_in | checked_in | done), today's entries +
 * minutes, the open entry if any, and this month's summary.
 *
 * Speed wave S5: the whole authenticated chain (session validation +
 * attendance reads) runs against a hard deadline. It previously had
 * NO server-side bound — Prisma is configured without pool/connect
 * timeouts, so a request that landed while the Neon compute was
 * waking (or its pooler was queued with connections held by earlier
 * aborted attempts) could pend until the platform killed the
 * function, long past the card's own client timeout. Now the route
 * answers 503 TIMEOUT at the deadline with an honest message and the
 * card offers a MANUAL retry; the underlying load is deduped/cached
 * in getMyAttendance, so the retry usually lands on the completed
 * result instead of starting a second full chain.
 */
import { NextResponse } from "next/server";
import { getMyAttendance } from "@/team/attendance";
import { requireTeamSession, teamErrorResponse } from "@/team/guard";

export const dynamic = "force-dynamic";

/** Total budget for guard + reads on this route (see header). */
const ATTENDANCE_DEADLINE_MS = 10_000;

/** Race `work` against the route deadline; resolves null on timeout.
 *  The losing promise keeps running in the background (a Prisma query
 *  cannot be cancelled from here) — its result still lands in the
 *  getMyAttendance cache, which is what makes the manual retry fast. */
async function withinDeadline<T>(work: Promise<T>, deadlineAtMs: number): Promise<T | null> {
  const remainingMs = deadlineAtMs - Date.now();
  if (remainingMs <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), remainingMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function timeoutResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "TIMEOUT",
        message: "সার্ভার সাড়া দিতে দেরি করছে — আবার চেষ্টা করুন। / Server is slow to respond — please retry.",
      },
    },
    { status: 503 },
  );
}

export async function GET() {
  const deadlineAtMs = Date.now() + ATTENDANCE_DEADLINE_MS;
  const guard = await withinDeadline(requireTeamSession(), deadlineAtMs);
  if (guard === null) return timeoutResponse();
  if (!guard.ok) return guard.response;
  try {
    const mine = await withinDeadline(getMyAttendance(guard.user.id), deadlineAtMs);
    if (mine === null) return timeoutResponse();
    return NextResponse.json({
      data: { user: { id: guard.user.id, name: guard.user.name ?? "" }, ...mine },
      meta: { persistence: "database" },
    });
  } catch (error) {
    return teamErrorResponse(error);
  }
}
