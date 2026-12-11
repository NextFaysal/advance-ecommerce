"use client";

/**
 * Channel health strip (W7, compacted in the 2026-12-11 redesign):
 * GET /api/v1/admin/inbox/health — per-channel configured/ok with
 * Meta's scrubbed bilingual detail. Honest states only: not
 * configured ≠ ok, a failed check is shown as a problem, and a
 * failed health request never renders all-ok. Merely-unconfigured
 * channels are quiet dots, not giant banners; a configured channel
 * with a real problem still gets its detail line. Also hosts the
 * optional browser-notification permission button (realtime
 * decision: 20s polling kept — see inbox-client).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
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

  const problems = (channels ?? []).filter((c) => c.configured && !c.ok);

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {s.healthTitle}
        </span>
        {channels === null && !failed ? (
          <span aria-hidden="true" className="flex items-center gap-2">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className="h-5 w-24 animate-pulse rounded-full bg-surface-2" />
            ))}
            <span className="sr-only">{s.healthLoading}</span>
          </span>
        ) : failed ? (
          <span role="alert" className="text-xs font-medium text-danger">
            {s.healthFailed}
          </span>
        ) : (
          (channels ?? []).map((c) => (
            <span
              key={c.channel}
              className="inline-flex items-center gap-1.5 text-xs text-text-muted"
              title={`${locale === "bn" ? c.detail.bn : c.detail.en} · ${interpolate(
                s.healthCheckedAt,
                {
                  when: formatDisplayDateTime(c.checkedAt, locale, {
                    variant: "compact",
                  }),
                },
              )}`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  !c.configured
                    ? "bg-text-subtle/50"
                    : c.ok
                      ? "bg-success-solid"
                      : "bg-danger"
                }`}
              />
              <span className="font-medium text-text-main">
                {channelLabel(c.channel, s)}
              </span>
              {!c.configured
                ? s.healthNotConfigured
                : c.ok
                  ? s.healthOk
                  : s.healthProblem}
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
            className="inline-flex min-h-[44px] items-center rounded-lg px-1 text-xs font-semibold underline hover:text-brand-700 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 dark:hover:text-brand-300"
          >
            {s.liveSettingsLink}
          </Link>
        </span>
      </div>
      {problems.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5 text-xs font-medium text-danger">
          {problems.map((c) => (
            <li key={c.channel}>
              {channelLabel(c.channel, s)}: {locale === "bn" ? c.detail.bn : c.detail.en}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
