"use client";

/**
 * Birthday offers admin card — CRM W5. Status (enabled/discount/
 * last run with notification outcomes/issued total) from
 * GET /api/v1/admin/marketing/birthday, manual run-now via
 * POST .../birthday/run (marketing.campaign). Next automatic run
 * is honestly "cron not wired yet" until W6.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MARKETING_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

interface BirthdayStatus {
  enabled: boolean;
  windowDays: number;
  discountPercent: number;
  lastRun: {
    ranAt: string;
    candidates: number;
    issuedCount: number;
    notifications: { sent: number; failed: number; skipped: number };
  } | null;
  issuedTotal: number;
  nextRunAt: string | null;
}

export default function BirthdayCard() {
  const { locale } = useLocale();
  const s = pick(locale, MARKETING_STRINGS);
  const [status, setStatus] = useState<BirthdayStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/v1/admin/marketing/birthday");
    const body = (await res.json().catch(() => ({}))) as {
      data?: BirthdayStatus;
      error?: { message?: string };
    };
    if (res.ok && body.data) {
      setStatus(body.data);
    } else {
      setNotice(
        apiErrorText(
          body.error,
          locale,
          interpolate(s.birthdayLoadFailed, { status: res.status }),
        ),
      );
    }
  }, [locale, s]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runNow() {
    setRunning(true);
    setNotice(null);
    const res = await fetch("/api/v1/admin/marketing/birthday/run", { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as {
      data?: {
        candidates: number;
        issued: unknown[];
        alreadyIssued: number;
        notifications: { sent: number; failed: number; skipped: number };
      };
      error?: { message?: string };
    };
    setRunning(false);
    if (!res.ok || !body.data) {
      setNotice(
        apiErrorText(
          body.error,
          locale,
          interpolate(s.birthdayLoadFailed, { status: res.status }),
        ),
      );
      return;
    }
    setNotice(
      interpolate(s.birthdayRunDone, {
        candidates: body.data.candidates,
        issued: body.data.issued.length,
        already: body.data.alreadyIssued,
        sent: body.data.notifications.sent,
        failed: body.data.notifications.failed,
        skipped: body.data.notifications.skipped,
      }),
    );
    await load();
  }

  return (
    <Card className="mt-6">
      <h3 className="font-semibold text-text-main">{s.birthdayTitle}</h3>
      <p className="mt-1 text-sm text-text-muted">{s.birthdayIntro}</p>
      {status ? (
        <div className="mt-3 space-y-1 text-sm text-text-muted">
          <p>
            {status.enabled ? s.birthdayEnabled : s.birthdayDisabled}
            {" · "}
            {interpolate(s.birthdayDiscount, {
              percent: status.discountPercent,
              days: status.windowDays,
            })}
          </p>
          <p>
            {status.lastRun
              ? interpolate(s.birthdayLastRun, {
                  time: new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
                    timeZone: "Asia/Dhaka",
                    day: "numeric",
                    month: "short",
                    hour: "numeric",
                    minute: "2-digit",
                    hour12: true,
                  }).format(new Date(status.lastRun.ranAt)),
                  candidates: status.lastRun.candidates,
                  issued: status.lastRun.issuedCount,
                  sent: status.lastRun.notifications.sent,
                  failed: status.lastRun.notifications.failed,
                  skipped: status.lastRun.notifications.skipped,
                })
              : s.birthdayNeverRun}
          </p>
          <p>{interpolate(s.birthdayIssuedTotal, { count: status.issuedTotal })}</p>
          <p>{s.birthdayNextRun}</p>
        </div>
      ) : null}
      <div className="mt-3">
        <Button type="button" disabled={running} onClick={() => void runNow()}>
          {running ? s.birthdayRunning : s.birthdayRunNow}
        </Button>
      </div>
      {notice ? (
        <p role="status" className="mt-2 text-sm text-text-muted">
          {notice}
        </p>
      ) : null}
    </Card>
  );
}
