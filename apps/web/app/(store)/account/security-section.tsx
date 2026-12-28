"use client";

/**
 * Password security section on /account (E1, 2026-12-10).
 *
 * Renders one of two forms against POST /api/v1/public/account/password:
 *   - no password yet (OTP / Google account) → SET: new + confirm
 *     only; the live session is the proof.
 *   - password exists → CHANGE: current + new + confirm; the API
 *     verifies the current password server-side.
 * On success the API has already revoked every other session (this
 * device stays signed in); the section shows the outcome copy from
 * ACCOUNT_STRINGS and refreshes the route so the sign-in methods
 * list above flips to "password set".
 *
 * The client-side length/match checks are UX only — the API
 * enforces the same policy (min 8 chars, the registration bounds)
 * and its generic failure message is what renders on a server
 * rejection. No password ever renders back into the page.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { COMMON_STRINGS } from "@/i18n/dictionaries";
import { ACCOUNT_STRINGS } from "./strings";

interface SecuritySectionProps {
  hasPassword: boolean;
}

interface ApiResult {
  data?: { customer?: unknown };
  error?: { message?: string };
}

export default function SecuritySection({ hasPassword }: SecuritySectionProps) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const common = pick(locale, COMMON_STRINGS);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageOk, setMessageOk] = useState(false);

  function fail(text: string) {
    setMessageOk(false);
    setMessage(text);
  }

  async function handleSubmit() {
    setMessage("");
    if (hasPassword && current === "") return fail(s.securityCurrentRequired);
    if (next.length < 8) return fail(s.securityTooShort);
    if (next !== confirm) return fail(s.securityMismatch);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(hasPassword ? { currentPassword: current } : {}),
          newPassword: next,
        }),
      });
      const data = (await res.json().catch(() => null)) as ApiResult | null;
      if (res.ok && data?.data?.customer) {
        setMessageOk(true);
        setMessage(hasPassword ? s.securityChangeSuccess : s.securitySetSuccess);
        setCurrent("");
        setNext("");
        setConfirm("");
        router.refresh();
      } else {
        fail(data?.error?.message ?? s.securityFailed);
      }
    } catch {
      fail(s.securityFailed);
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "mt-1 block min-h-[44px] w-full max-w-md rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition focus:border-ring focus:ring-[3px] focus:ring-primary/20";

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.securityTitle}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-strong text-white"
        >
          <Icon name="shield" size={18} />
        </span>
        {s.securityTitle}
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-muted">
        {hasPassword ? s.securityChangeDesc : s.securitySetDesc}
      </p>

      <div className="mt-4 space-y-4">
        {hasPassword ? (
          <label className="block">
            <span className="text-sm font-medium">{s.securityCurrentPassword}</span>
            <input
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              disabled={busy}
              className={inputCls}
            />
          </label>
        ) : null}
        <label className="block">
          <span className="text-sm font-medium">{s.securityNewPassword}</span>
          <input
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            disabled={busy}
            className={inputCls}
          />
          <span className="mt-1 block text-xs text-text-muted">{s.securityPolicyHint}</span>
        </label>
        <label className="block">
          <span className="text-sm font-medium">{s.securityConfirmPassword}</span>
          <input
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            disabled={busy}
            className={inputCls}
          />
        </label>

        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={busy}
          className="rounded-xl bg-primary-strong px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? common.saving : hasPassword ? s.securityChangeButton : s.securitySetButton}
        </button>

        {message ? (
          <p
            role="status"
            className={`rounded-xl px-4 py-3 text-sm font-medium ${
              messageOk ? "bg-success-soft text-success-solid" : "bg-danger-soft text-danger"
            }`}
          >
            {message}
          </p>
        ) : null}
      </div>
    </section>
  );
}
