"use client";

/**
 * Referral actions island (programme Phase 3): copy code/link,
 * WhatsApp share, and manual invite-code entry. All figures/link
 * arrive as props from the server read model (loyalty-model.ts) —
 * this component never derives a reward or a URL itself. Manual
 * entry posts to /api/v1/public/account/referral/bind; the server
 * re-validates everything (auth, flag, self/velocity/old-customer)
 * and its localized error message is what renders.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";

interface ReferralActionsProps {
  code: string;
  link: string | null;
  refereeRewardPoints: number;
  /** False when this customer is already bound as a referee — the
   *  manual entry form would only ever refuse, so it is not shown. */
  canBind: boolean;
}

type BindPhase =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done" }
  | { kind: "error"; message: string };

export default function ReferralActions({
  code,
  link,
  refereeRewardPoints,
  canBind,
}: ReferralActionsProps) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [bind, setBind] = useState<BindPhase>({ kind: "idle" });

  async function copyText(kind: "code" | "link", text: string) {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 2500);
    } catch {
      // Clipboard API unavailable (permissions/insecure context):
      // honest failure copy, the text stays visible to copy by hand.
      setCopyFailed(true);
    }
  }

  async function submitManualCode() {
    const value = manualCode.trim();
    if (!value || bind.kind === "busy") return;
    setBind({ kind: "busy" });
    try {
      const res = await fetch("/api/v1/public/account/referral/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: value }),
      });
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      if (res.ok) {
        setBind({ kind: "done" });
        setManualCode("");
        router.refresh();
        return;
      }
      setBind({
        kind: "error",
        message: body?.error?.message || s.referralManualGenericError,
      });
    } catch {
      setBind({ kind: "error", message: s.referralManualGenericError });
    }
  }

  const shareText = link
    ? interpolate(s.referralShareText, { refereePoints: refereeRewardPoints, link })
    : "";
  const whatsappUrl = link ? `https://wa.me/?text=${encodeURIComponent(shareText)}` : null;

  return (
    <div className="mt-4">
      <dl className="space-y-4 text-sm">
        <div>
          <dt className="text-text-muted">{s.referralCodeLabel}</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-mono text-base font-bold tracking-wide text-brand-700">{code}</span>
            <button
              type="button"
              onClick={() => void copyText("code", code)}
              className="min-h-11 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50"
            >
              {copied === "code" ? s.referralCopied : s.referralCopy}
            </button>
          </dd>
        </div>
        {link ? (
          <div>
            <dt className="text-text-muted">{s.referralLinkLabel}</dt>
            <dd className="mt-1 break-all font-mono text-[13px] leading-6 text-text-main">{link}</dd>
            <dd className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void copyText("link", link)}
                className="min-h-11 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50"
              >
                {copied === "link" ? s.referralCopied : s.referralCopy}
              </button>
              {whatsappUrl ? (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center rounded-xl bg-brand-600 px-4 text-sm font-semibold text-white transition hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50"
                >
                  {s.referralWhatsapp}
                </a>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {copyFailed ? (
        <p className="mt-2 text-sm leading-6 text-danger" role="alert">
          {s.referralCopyFailed}
        </p>
      ) : null}

      {canBind ? (
        <div className="mt-6 border-t border-border pt-5">
          <h3 className="text-sm font-bold text-text-main">{s.referralManualTitle}</h3>
          <p className="mt-1.5 text-sm leading-6 text-text-muted">{s.referralManualDesc}</p>
          {bind.kind === "done" ? (
            <p className="mt-3 rounded-xl bg-success-soft px-4 py-3 text-sm font-medium leading-6 text-success-solid" role="status">
              {s.referralManualSuccess}
            </p>
          ) : (
            <>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <label className="sr-only" htmlFor="referral-manual-code">
                  {s.referralManualTitle}
                </label>
                <input
                  id="referral-manual-code"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value.toUpperCase())}
                  placeholder={s.referralManualPlaceholder}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={32}
                  className="min-h-11 w-full rounded-xl border border-border bg-card px-3.5 font-mono text-base uppercase tracking-wide text-text-main outline-none transition placeholder:text-text-muted/70 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 sm:max-w-xs"
                />
                <button
                  type="button"
                  onClick={() => void submitManualCode()}
                  disabled={bind.kind === "busy" || manualCode.trim() === ""}
                  className="min-h-11 shrink-0 rounded-xl bg-brand-600 px-5 text-sm font-semibold text-white transition hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {bind.kind === "busy" ? s.loading : s.referralManualSubmit}
                </button>
              </div>
              {bind.kind === "error" ? (
                <p className="mt-2 text-sm leading-6 text-danger" role="alert">
                  {bind.message}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
