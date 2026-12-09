/**
 * Staff attendance (ADV-27 remainder, doc 22).
 *
 * One Setting doc per month: `team.attendance.<yyyy-mm>` =
 * { version: 1, entries: [{ userId, date, checkInAt, checkOutAt?,
 * note?, shiftName? }] } — date is the Asia/Dhaka calendar date of the
 * CHECK-IN; a night shift checked in at 23:00 and out at 02:00 keeps
 * the whole session on the check-in date (standard roster practice).
 *
 * Rules (deliberately small, nothing invented):
 * - Check-in while an entry is still OPEN returns that same entry
 *   (flagged alreadyOpen) — a duplicate row is never created.
 * - After a check-out, a NEW check-in the same day starts a second
 *   session; the day's hours are the sum of its closed sessions.
 * - Check-out with no open entry is a 409, not a silent no-op.
 * - The matched shift name is recorded at check-in (see shifts.ts).
 * - Hours come only from recorded in/out pairs; an open entry
 *   contributes 0 minutes until it is closed.
 */
import { z } from "zod";
import { dhakaYmdOf, shiftYmd, todayDhakaYmd } from "@/lib/dhaka-date";
import { cached, evictCached } from "@/lib/ttl-cache";
import { TeamError, daysInMonth, readDoc, writeDoc } from "./docs";
import { listShifts, matchShift } from "./shifts";

export const attendanceEntrySchema = z.object({
  userId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkInAt: z.string().min(1),
  checkOutAt: z.string().min(1).optional(),
  note: z.string().max(500).optional(),
  shiftName: z.string().max(80).optional(),
});

export type AttendanceEntry = z.infer<typeof attendanceEntrySchema>;

const attendanceDocSchema = z.object({
  version: z.literal(1),
  entries: z.array(attendanceEntrySchema),
});

type AttendanceDoc = z.infer<typeof attendanceDocSchema>;

const EMPTY_DOC: AttendanceDoc = { version: 1, entries: [] };

export function attendanceKey(month: string): string {
  return `team.attendance.${month}`;
}

async function readMonthDoc(month: string): Promise<AttendanceDoc> {
  return readDoc(attendanceKey(month), attendanceDocSchema, EMPTY_DOC);
}

export function entryMinutes(entry: AttendanceEntry): number {
  if (!entry.checkOutAt) return 0;
  const ms = new Date(entry.checkOutAt).getTime() - new Date(entry.checkInAt).getTime();
  return ms > 0 ? Math.round(ms / 60000) : 0;
}

export function isOpen(entry: AttendanceEntry): boolean {
  return entry.checkOutAt === undefined;
}

/** The user's open entry, searching today's doc and — for overnight
 *  sessions — yesterday's doc (which may be last month's).
 *
 *  Speed wave S4: the candidate month docs are read in PARALLEL (they
 *  used to be awaited one at a time) and the search still checks them
 *  in the original order (today's month first), so the result is
 *  identical. `prefetched` lets a caller that already read a month doc
 *  (getMyAttendance reads the current month for its summary) hand it
 *  over instead of paying a second identical read. */
async function findOpenEntry(
  userId: string,
  now: Date,
  prefetched?: ReadonlyMap<string, AttendanceDoc>,
): Promise<{ month: string; doc: AttendanceDoc; index: number } | null> {
  const today = dhakaYmdOf(now);
  const yesterday = shiftYmd(today, -1);
  const months = [...new Set([today.slice(0, 7), yesterday.slice(0, 7)])];
  const docs = await Promise.all(
    months.map((month) => prefetched?.get(month) ?? readMonthDoc(month)),
  );
  for (let i = 0; i < months.length; i++) {
    const doc = docs[i] as AttendanceDoc;
    const index = doc.entries.findIndex((e) => e.userId === userId && isOpen(e));
    if (index >= 0) return { month: months[i] as string, doc, index };
  }
  return null;
}

export interface CheckInResult {
  entry: AttendanceEntry;
  /** True when an already-open entry was returned instead of created. */
  alreadyOpen: boolean;
}

export async function checkIn(userId: string, now: Date = new Date()): Promise<CheckInResult> {
  const open = await findOpenEntry(userId, now);
  if (open) {
    // Another instance may have opened this entry while this one held
    // a pre-check-in cached /me snapshot — drop it so the card's
    // refetch re-reads instead of serving the stale state.
    evictCached(myAttendanceCacheKey(userId, now));
    return { entry: open.doc.entries[open.index] as AttendanceEntry, alreadyOpen: true };
  }
  const date = dhakaYmdOf(now);
  const month = date.slice(0, 7);
  const shifts = await listShifts();
  const shift = matchShift(shifts, userId, now);
  const entry: AttendanceEntry = {
    userId,
    date,
    checkInAt: now.toISOString(),
    ...(shift ? { shiftName: shift.name } : {}),
  };
  const doc = await readMonthDoc(month);
  doc.entries.push(entry);
  await writeDoc(attendanceKey(month), doc, userId);
  evictCached(myAttendanceCacheKey(userId, now));
  return { entry, alreadyOpen: false };
}

export async function checkOut(userId: string, now: Date = new Date()): Promise<AttendanceEntry> {
  const open = await findOpenEntry(userId, now);
  if (!open) {
    throw new TeamError(
      "NO_OPEN_ENTRY",
      "কোনো খোলা চেক-ইন নেই — আগে চেক-ইন করুন। / No open check-in to close.",
      409,
    );
  }
  const entry = open.doc.entries[open.index] as AttendanceEntry;
  entry.checkOutAt = now.toISOString();
  await writeDoc(attendanceKey(open.month), open.doc, userId);
  evictCached(myAttendanceCacheKey(userId, now));
  return entry;
}

/* ------------------------------------------------------------------ */
/* Read models                                                         */
/* ------------------------------------------------------------------ */

export interface DaySummary {
  date: string;
  sessions: number;
  minutes: number;
  open: boolean;
  shiftNames: string[];
}

export interface UserMonthSummary {
  userId: string;
  presentDays: number;
  totalMinutes: number;
  openSessions: number;
  days: Record<string, DaySummary>;
}

export function summarizeMonth(entries: AttendanceEntry[], month: string): UserMonthSummary[] {
  const byUser = new Map<string, UserMonthSummary>();
  for (const entry of entries) {
    if (!entry.date.startsWith(month)) continue;
    let summary = byUser.get(entry.userId);
    if (!summary) {
      summary = { userId: entry.userId, presentDays: 0, totalMinutes: 0, openSessions: 0, days: {} };
      byUser.set(entry.userId, summary);
    }
    const day = (summary.days[entry.date] ??= {
      date: entry.date,
      sessions: 0,
      minutes: 0,
      open: false,
      shiftNames: [],
    });
    day.sessions += 1;
    day.minutes += entryMinutes(entry);
    if (isOpen(entry)) {
      day.open = true;
      summary.openSessions += 1;
    }
    if (entry.shiftName && !day.shiftNames.includes(entry.shiftName)) {
      day.shiftNames.push(entry.shiftName);
    }
    summary.totalMinutes += entryMinutes(entry);
  }
  for (const summary of byUser.values()) {
    summary.presentDays = Object.keys(summary.days).length;
  }
  return [...byUser.values()];
}

export async function getMonthEntries(month: string): Promise<AttendanceEntry[]> {
  const doc = await readMonthDoc(month);
  return doc.entries;
}

export interface MyAttendance {
  today: string;
  state: "not_checked_in" | "checked_in" | "done";
  todayEntries: AttendanceEntry[];
  todayMinutes: number;
  openEntry: AttendanceEntry | null;
  month: string;
  monthSummary: UserMonthSummary | null;
}

/* Speed wave S5: the dashboard card's /me read is cached per user
 * for a few seconds in-process (promise-deduped via lib/ttl-cache, so
 * concurrent loads share ONE read chain). Why: the authenticated path
 * is serial Neon round-trips (session validation, then the month
 * Setting doc, plus yesterday's month doc on month-boundary days),
 * and on Vercel every reload / manual retry can land on a DIFFERENT
 * cold instance where nothing is warm — each attempt re-paid the full
 * chain, which is how one slow reload compounded into 60–90 s of
 * pending requests. A short cache makes a retry (or the refetch after
 * a check-in/out on another tab of the same instance) answer from the
 * completed load instead of re-queueing on the pooler.
 *
 * Freshness trade-off (same pattern as the owner-approved 30 s
 * session memo in lib/auth.ts, with a shorter fuse): another
 * instance's check-in/out can leave this instance's snapshot stale
 * for at most MY_ATTENDANCE_CACHE_TTL_MS. That is safe here —
 * check-in/out re-validate against the DB server-side and are
 * idempotent (already-open returns the same entry; check-out with no
 * open entry is a 409), so a stale card can never create a duplicate
 * or lose a session; it self-corrects on the next load. Mutations on
 * THIS instance evict immediately (checkIn / checkOut above). */
const MY_ATTENDANCE_CACHE_TTL_MS = 10_000;

function myAttendanceCacheKey(userId: string, now: Date): string {
  return `team:attendance:me:${userId}:${todayDhakaYmd(now)}`;
}

export async function getMyAttendance(userId: string, now: Date = new Date()): Promise<MyAttendance> {
  return cached(myAttendanceCacheKey(userId, now), MY_ATTENDANCE_CACHE_TTL_MS, () =>
    loadMyAttendance(userId, now),
  );
}

async function loadMyAttendance(userId: string, now: Date): Promise<MyAttendance> {
  const today = todayDhakaYmd(now);
  const month = today.slice(0, 7);
  // S4: read this month's doc ONCE and hand it to findOpenEntry —
  // previously getMonthEntries + findOpenEntry read the same doc
  // twice (plus yesterday's doc serially after both), so the
  // dashboard card's route paid 3 serial DB reads for 2 documents.
  const doc = await readMonthDoc(month);
  const entries = doc.entries;
  const mine = entries.filter((e) => e.userId === userId);
  const todayEntries = mine.filter((e) => e.date === today);
  // An overnight open entry from yesterday still means "checked in".
  const open = await findOpenEntry(userId, now, new Map([[month, doc]]));
  const openEntry = open ? (open.doc.entries[open.index] as AttendanceEntry) : null;
  const todayMinutes = todayEntries.reduce((s, e) => s + entryMinutes(e), 0);
  const state: MyAttendance["state"] =
    openEntry !== null ? "checked_in" : todayEntries.length > 0 ? "done" : "not_checked_in";
  const summary = summarizeMonth(mine, month).find((s) => s.userId === userId) ?? null;
  return { today, state, todayEntries, todayMinutes, openEntry, month, monthSummary: summary };
}

export { daysInMonth };
