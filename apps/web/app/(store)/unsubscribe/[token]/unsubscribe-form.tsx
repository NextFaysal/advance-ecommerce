"use client";

/**
 * Unsubscribe controls (CRM W4): per-channel opt-out + one-click
 * opt-out-all against /api/v1/public/unsubscribe/[token]. State shown
 * is the server's, refreshed from each POST response — never assumed.
 */
import { useState } from "react";
import type { ConsentChannel, ConsentState } from "@/customers/consent";
import type { UnsubscribeStrings } from "./strings";

const CHANNELS: ConsentChannel[] = ["sms", "email", "whatsapp", "push"];

export default function UnsubscribeForm({
  token,
  initialConsent,
  s,
}: {
  token: string;
  initialConsent: ConsentState;
  s: UnsubscribeStrings;
}) {
  const [consent, setConsent] = useState<ConsentState>(initialConsent);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const label: Record<ConsentChannel, string> = {
    sms: s.channelSms,
    email: s.channelEmail,
    whatsapp: s.channelWhatsapp,
    push: s.channelPush,
  };

  async function optOut(channel: ConsentChannel | "all") {
    if (busy) return;
    setBusy(channel);
    setFailed(false);
    try {
      const res = await fetch(`/api/v1/public/unsubscribe/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { consent?: ConsentState };
      } | null;
      if (!res.ok || !json?.data?.consent) throw new Error("opt-out failed");
      setConsent(json.data.consent);
      setNotice(channel === "all" ? s.doneAll : s.doneOne);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }

  const anyOn = CHANNELS.some((c) => consent[c]);

  return (
    <div>
      <ul className="divide-y divide-border">
        {CHANNELS.map((channel) => (
          <li key={channel} className="flex min-h-11 items-center justify-between gap-3 py-3">
            <span className="text-sm font-medium text-text-main">
              {label[channel]}
              <span className="ml-2 text-xs font-normal text-text-muted">
                {consent[channel] ? s.on : s.off}
              </span>
            </span>
            {consent[channel] ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => optOut(channel)}
                className="min-h-11 shrink-0 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2 disabled:opacity-50"
              >
                {busy === channel ? s.working : s.stopThis}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {anyOn ? (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => optOut("all")}
          className="mt-4 min-h-11 w-full rounded-xl bg-brand-600 px-4 text-sm font-bold text-white transition hover:bg-brand-700 disabled:opacity-50"
        >
          {busy === "all" ? s.working : s.stopAll}
        </button>
      ) : null}
      {notice ? (
        <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          {notice}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600 dark:bg-rose-500/10 dark:text-rose-300">
          {s.failed}
        </p>
      ) : null}
    </div>
  );
}
