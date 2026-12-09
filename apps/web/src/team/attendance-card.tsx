"use client";

/**
 * "আমার উপস্থিতি" card (ADV-27 remainder) — mounted on the admin
 * dashboard home. Self-fetching over /api/v1/admin/team/attendance/me
 * (+ check-in / check-out POSTs). Any signed-in staff member sees
 * their OWN state only; the team-wide grid lives on /admin/team.
 *
 * The buttons perform the real state transition server-side; the card
 * re-fetches after every action and shows exactly what the API
 * returned (including the already-checked-in note).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick, type Locale } from "@/i18n/locale";

/**
 * Card chrome strings (doc 30 pattern: `bn` written once, `en` typed
 * with the mapped type so parity is compile-checked). The status
 * sentences below still come from the attendance API's own wording
 * and stay as-is; only the card heading is dictionary-driven.
 */
const bn = {
  heading: "আমার উপস্থিতি",
};
type AttendanceCardStrings = { [K in keyof typeof bn]: string };
const en: AttendanceCardStrings = {
  heading: "My attendance",
};
const ATTENDANCE_CARD_STRINGS: Record<Locale, AttendanceCardStrings> = { bn, en };

interface MyAttendanceData {
  user: { id: string; name: string };
  today: string;
  state: "not_checked_in" | "checked_in" | "done";
  todayMinutes: number;
  openEntry: { checkInAt: string; date: string; shiftName?: string } | null;
  monthSummary: { presentDays: number; totalMinutes: number } | null;
}

/* Speed wave S4: every fetch in this card carries a hard timeout.
 * The card previously awaited /attendance/me with NO deadline, so a
 * request that pended (cold/wedged serverless instance, stalled DB
 * connection) left the card on "লোড হচ্ছে…" forever with the check-in
 * button disabled — the only exits from the loading state were the
 * fetch resolving or rejecting. An abort now lands in the same error
 * state as a network failure, and the error state offers a retry, so
 * the card can never sit in infinite loading again.
 *
 * Speed wave S5: the timeout drops to 12 s, just above the /me
 * route's own 10 s server deadline — the server now normally answers
 * first with an honest 503, and this abort remains only as a backstop
 * for a wedged connection. Retries are MANUAL only (the error state's
 * button): nothing in this card re-fires a fetch automatically after
 * a failure, because each automatic retry re-pays the route's serial
 * DB chain and queues behind the attempt it is retrying. Loads are
 * also deduped in-flight, so overlapping triggers (mount effect,
 * retry click, post-action refetch) can never stack parallel
 * identical requests. */
const FETCH_TIMEOUT_MS = 12_000;

async function fetchWithTimeout(input: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

const timeFmt = new Intl.DateTimeFormat("bn-BD", {
  timeZone: "Asia/Dhaka",
  hour: "2-digit",
  minute: "2-digit",
});

function hoursText(minutes: number): string {
  if (minutes <= 0) return "০ ঘণ্টা";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} ঘণ্টা ${m} মিনিট` : `${h} ঘণ্টা`;
}

export function AttendanceCard() {
  const { locale } = useLocale();
  const s = pick(locale, ATTENDANCE_CARD_STRINGS);
  const [data, setData] = useState<MyAttendanceData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  /* S5 in-flight dedupe: a second load() while one is already
   * running is a no-op — the running fetch updates the same state. */
  const loadInFlight = useRef(false);

  const load = useCallback(async () => {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    setLoading(true);
    setError("");
    try {
      const res = await fetchWithTimeout("/api/v1/admin/team/attendance/me", { cache: "no-store" });
      const json = (await res.json()) as { data?: MyAttendanceData; error?: { message: string } };
      if (!res.ok || !json.data) {
        setError(json.error?.message ?? "উপস্থিতির তথ্য আনা যায়নি।");
        return;
      }
      setData(json.data);
      setError("");
    } catch (e) {
      setError(
        isTimeout(e)
          ? "সার্ভার সাড়া দিতে দেরি করছে — আবার চেষ্টা করুন।"
          : "নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন।",
      );
    } finally {
      loadInFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (kind: "check-in" | "check-out") => {
      setBusy(true);
      setNote("");
      /* S5: refetch after the action ONLY when the POST actually
       * responded (success or a server error — server state is known
       * either way). On a timeout/network failure the outcome is
       * unknown and an automatic refetch would just queue a second
       * full DB chain behind the still-running first one; the note
       * tells the user to retry manually, and check-in/out are
       * idempotent server-side (already-open returns the same entry,
       * no open entry is a 409), so pressing the button again is
       * always safe. */
      let responded = false;
      try {
        const res = await fetchWithTimeout(`/api/v1/admin/team/attendance/${kind}`, { method: "POST" });
        responded = true;
        const json = (await res.json()) as {
          meta?: { note?: string };
          error?: { message: string };
        };
        if (!res.ok) {
          setNote(json.error?.message ?? "কাজটি সম্পন্ন হয়নি।");
        } else if (json.meta?.note) {
          setNote(json.meta.note);
        }
      } catch (e) {
        setNote(
          isTimeout(e)
            ? "সার্ভার সাড়া দিতে দেরি করছে — আবার চেষ্টা করুন।"
            : "নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন।",
        );
      } finally {
        setBusy(false);
        if (responded) void load();
      }
    },
    [load],
  );

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-h3">{s.heading}</h2>
          <p className="mt-1 text-small text-text-subtle">
            {data === null && loading && "লোড হচ্ছে…"}
            {error !== "" && error}
            {error !== "" && data === null && !loading && (
              <button
                type="button"
                onClick={() => void load()}
                className="ml-2 font-medium text-brand-700 underline underline-offset-2 hover:text-brand-600"
              >
                আবার চেষ্টা করুন
              </button>
            )}
            {data !== null &&
              (data.state === "not_checked_in" && "আজ এখনো চেক-ইন করেননি।")}
            {data !== null &&
              data.state === "checked_in" &&
              data.openEntry !== null &&
              `চেক-ইন: ${timeFmt.format(new Date(data.openEntry.checkInAt))} থেকে কাজ চলছে${
                data.openEntry.shiftName ? ` · শিফট: ${data.openEntry.shiftName}` : ""
              }${data.openEntry.date !== data.today ? ` (${data.openEntry.date} — রাতের শিফট)` : ""}`}
            {data !== null &&
              data.state === "done" &&
              `আজকের কাজ শেষ — মোট ${hoursText(data.todayMinutes)}। আবার চেক-ইন করলে নতুন সেশন শুরু হবে।`}
          </p>
          {data?.monthSummary && (
            <p className="mt-1 text-small text-text-subtle">
              এই মাসে উপস্থিতি: {data.monthSummary.presentDays} দিন · মোট {hoursText(data.monthSummary.totalMinutes)}
            </p>
          )}
          {note !== "" && <p className="mt-2 text-small font-medium text-warning-solid">{note}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.state === "checked_in" ? (
            <Button onClick={() => void act("check-out")} disabled={busy} className="min-h-[44px]">
              চেক-আউট করুন
            </Button>
          ) : (
            <Button onClick={() => void act("check-in")} disabled={busy || data === null} className="min-h-[44px]">
              চেক-ইন করুন
            </Button>
          )}
          <Link
            href="/admin/team"
            className="flex min-h-[44px] items-center rounded-md px-3 text-sm font-medium text-brand-700 ring-1 ring-border transition motion-fast hover:bg-brand-soft dark:text-brand-300"
          >
            টিম পেজ →
          </Link>
        </div>
      </div>
    </Card>
  );
}
