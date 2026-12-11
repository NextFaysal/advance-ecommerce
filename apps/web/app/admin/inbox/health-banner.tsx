"use client";

/**
 * Channel health banner (W7): GET /api/v1/admin/inbox/health —
 * per-channel configured/ok with Meta's scrubbed bilingual detail.
 * Honest states only: not configured ≠ ok, a failed check is shown
 * as a problem, and a failed health request never renders all-ok.
 * Also hosts the optional browser-notification permission button
 * (realtime decision: 20s polling kept — see inbox-client).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDisplayDateTime } from "@/lib/format-date";
import { interpolate, type Locale } from "@/i18n/locale";
import type { InboxStrings } from "./strings";
import {
  channelLabel,
  inboxApi,
  smallButtonClass,
  type ChannelHealthEntry,
} from "./inbox-shared";

export default function HealthBanner({
  s,
  locale,
}: {
  s: InboxStrings;
  locale: Locale;
}) {
  const [channels, setChannels] = useState<ChannelHealthEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [notifyState, setNotifyState] = useState<
    "unknown" | "granted" | "denied" | "default" | "unsupported"
  >("unknown");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await inboxApi<{ channels: ChannelHealthEntry[]; flagOn: boolean }>(
        "/api/v1/admin/inbox/health",
        locale,
        s.healthFailed,
      );
      if (cancelled) return;
      if (res.ok && res.data) setChannels(res.data.channels);
      else setFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [locale, s.healthFailed]);

  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotifyState("unsupported");
    } else {
      setNotifyState(Notification.permission);
    }
  }, []);

  const requestNotify = async () => {
    if (!("Notification" in window)) {
      setNotifyState("unsupported");
      return;
    }
    try {
      setNotifyState(await Notification.requestPermission());
    } catch {
      setNotifyState(Notification.permission);
    }
  };

  return (
    <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-text-main">{s.healthTitle}</span>
        {channels === null && !failed ? (
          <span className="text-xs text-text-muted">{s.healthLoading}</span>
        ) : failed ? (
          <span className="text-xs font-medium text-danger">{s.healthFailed}</span>
        ) : (
          (channels ?? []).map((c) => (
            <span
              key={c.channel}
              className="inline-flex flex-wrap items-center gap-1.5"
              title={`${locale === "bn" ? c.detail.bn : c.detail.en} · ${interpolate(
                s.healthCheckedAt,
                {
                  when: formatDisplayDateTime(c.checkedAt, locale, {
                    variant: "compact",
                  }),
                },
              )}`}
            >
              <Badge tone={!c.configured ? "neutral" : c.ok ? "success" : "danger"}>
                {channelLabel(c.channel, s)}:{" "}
                {!c.configured
                  ? s.healthNotConfigured
                  : c.ok
                    ? s.healthOk
                    : s.healthProblem}
              </Badge>
            </span>
          ))
        )}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {notifyState === "default" ? (
            <button type="button" className={smallButtonClass} onClick={() => void requestNotify()}>
              {s.notifyEnable}
            </button>
          ) : notifyState === "granted" ? (
            <span className="text-xs text-text-muted">{s.notifyOn}</span>
          ) : notifyState === "denied" ? (
            <span className="text-xs text-text-muted">{s.notifyDenied}</span>
          ) : notifyState === "unsupported" ? (
            <span className="text-xs text-text-muted">{s.notifyUnsupported}</span>
          ) : null}
          <Link
            href="/admin/settings/integrations"
            className="inline-flex min-h-[44px] items-center text-xs font-semibold underline hover:text-brand-700 dark:hover:text-brand-300"
          >
            {s.liveSettingsLink}
          </Link>
        </span>
      </div>
      {channels && channels.some((c) => c.configured && !c.ok) ? (
        <ul className="mt-2 space-y-0.5 text-xs text-danger">
          {channels
            .filter((c) => c.configured && !c.ok)
            .map((c) => (
              <li key={c.channel}>
                {channelLabel(c.channel, s)}: {locale === "bn" ? c.detail.bn : c.detail.en}
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
