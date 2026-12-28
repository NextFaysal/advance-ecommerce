"use client";

/**
 * Privacy & data section on /account (ADV-29): data export download
 * + account deletion (anonymisation) with a fresh proof of control.
 *
 * The proof flow mirrors the API contract of
 * POST /api/v1/public/account/delete:
 *   password account → re-enter the password here
 *   OTP account      → "কোড পাঠান" issues a fresh sign-in code to
 *                      the account phone, then the code is entered
 *   Google-only      → type the account email (placeholder phone —
 *                      no SMS can ever reach it)
 * The retention explanation above the confirm checkbox is the
 * informed-consent copy: orders stay for accounting (with the
 * name/address snapshot inside each order record), everything
 * personal on the profile is anonymised or deleted. On success the
 * server has already deleted every session and cleared the cookie;
 * the browser just leaves for the homepage.
 */
import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { COMMON_STRINGS } from "@/i18n/dictionaries";
import { ACCOUNT_STRINGS } from "./strings";

export type DeleteProofKind = "password" | "otp" | "email";

interface PrivacySectionProps {
  proofKind: DeleteProofKind;
  phoneMasked: string;
  email: string | null;
}

type Stage = "idle" | "confirm" | "otp-sent" | "done";

interface ApiError {
  error?: { code?: string; message?: string };
  data?: { proofRequired?: string; deleted?: boolean };
}

export default function PrivacySection({ proofKind, phoneMasked, email }: PrivacySectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const common = pick(locale, COMMON_STRINGS);
  const [stage, setStage] = useState<Stage>("idle");
  const [understood, setUnderstood] = useState(false);
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [emailConfirm, setEmailConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageOk, setMessageOk] = useState(false);

  function fail(text: string) {
    setMessageOk(false);
    setMessage(text);
  }

  async function postDelete(body: Record<string, unknown>): Promise<ApiError | null> {
    const res = await fetch("/api/v1/public/account/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json().catch(() => null)) as ApiError | null;
  }

  async function handleRequestOtp() {
    setMessage("");
    setBusy(true);
    try {
      const data = await postDelete({ confirm: true });
      if (data?.data?.proofRequired === "otp") {
        setStage("otp-sent");
        setMessageOk(true);
        setMessage(interpolate(s.privacyOtpSent, { phone: phoneMasked }));
      } else {
        fail(data?.error?.message ?? s.privacyOtpSendFailed);
      }
    } catch {
      fail(s.privacyServerUnreachable);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    setMessage("");
    if (!understood) {
      fail(s.privacyConfirmFirst);
      return;
    }
    const body: Record<string, unknown> = { confirm: true };
    if (proofKind === "password") {
      if (password === "") return fail(s.privacyPasswordRequired);
      body.password = password;
    } else if (proofKind === "otp") {
      if (!/^\d{6}$/.test(otpCode)) return fail(s.privacyOtpRequired);
      body.otpCode = otpCode;
    } else {
      if (emailConfirm.trim() === "") return fail(s.privacyEmailRequired);
      body.emailConfirm = emailConfirm.trim();
    }
    setBusy(true);
    try {
      const data = await postDelete(body);
      if (data?.data?.deleted) {
        setStage("done");
        setMessageOk(true);
        setMessage(s.privacyDeleted);
        window.setTimeout(() => {
          window.location.href = "/";
        }, 1800);
      } else {
        fail(data?.error?.message ?? s.privacyDeleteFailed);
      }
    } catch {
      fail(s.privacyDeleteUncertain);
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "mt-1 block min-h-[44px] w-full max-w-md rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition focus:border-ring focus:ring-[3px] focus:ring-primary/20";

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.privacyTitle}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-strong text-white"
        >
          <Icon name="shield" size={18} />
        </span>
        {s.privacyTitle}
      </h2>

      <div className="mt-4">
        <h3 className="text-sm font-bold text-text-main">{s.privacyDownloadHeading}</h3>
        <p className="mt-1 text-sm leading-6 text-text-muted">
          {s.privacyDownloadDesc}
        </p>
        <a
          href="/api/v1/public/account/data-export"
          className="mt-3 inline-block rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold text-text-main transition hover:bg-surface-2"
        >
          {s.privacyDownloadButton}
        </a>
      </div>

      <div className="mt-6 border-t border-border pt-5">
        <h3 className="text-sm font-bold text-danger">{s.privacyDeleteHeading}</h3>
        <p className="mt-1 text-sm leading-6 text-text-muted">
          {s.privacyDeleteDescBefore}{" "}
          <span className="font-semibold text-text-main">
            {s.privacyDeleteDescStrong}
          </span>{" "}
          {s.privacyDeleteDescAfter}
        </p>

        {stage === "done" ? (
          <p role="status" className="mt-3 rounded-xl bg-success-soft px-4 py-3 text-sm font-medium text-success-solid">
            {message}
          </p>
        ) : stage === "idle" ? (
          <button
            type="button"
            onClick={() => setStage("confirm")}
            className="mt-3 rounded-xl border border-danger/30 bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger transition hover:bg-danger/20"
          >
            {s.privacyDeleteWant}
          </button>
        ) : (
          <div className="mt-4 space-y-4">
            <label className="flex items-start gap-2.5 text-sm leading-6 text-text-main">
              <input
                type="checkbox"
                checked={understood}
                onChange={(e) => setUnderstood(e.target.checked)}
                className="mt-1 h-5 w-5 shrink-0"
              />
              <span>
                {s.privacyUnderstand}
              </span>
            </label>

            {proofKind === "password" ? (
              <label className="block">
                <span className="text-sm font-medium">{s.privacyPasswordPrompt}</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                  className={inputCls}
                />
              </label>
            ) : proofKind === "otp" ? (
              <div className="space-y-3">
                {stage === "confirm" ? (
                  <button
                    type="button"
                    onClick={() => void handleRequestOtp()}
                    disabled={busy}
                    className="rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold text-text-main transition hover:bg-surface-2 disabled:opacity-50"
                  >
                    {busy ? s.privacySending : interpolate(s.privacySendCode, { phone: phoneMasked })}
                  </button>
                ) : (
                  <label className="block">
                    <span className="text-sm font-medium">{s.privacyOtpPrompt}</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
                      disabled={busy}
                      className={inputCls}
                    />
                  </label>
                )}
              </div>
            ) : (
              <label className="block">
                <span className="text-sm font-medium">
                  {s.privacyEmailPrompt}{email ? ` (${email})` : ""}
                </span>
                <input
                  type="email"
                  autoComplete="email"
                  value={emailConfirm}
                  onChange={(e) => setEmailConfirm(e.target.value)}
                  disabled={busy}
                  className={inputCls}
                />
              </label>
            )}

            {stage === "confirm" || stage === "otp-sent" ? (
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  disabled={busy || (proofKind === "otp" && stage !== "otp-sent")}
                  className="rounded-xl bg-danger px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? s.privacyDeleting : s.privacyDeleteFinal}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStage("idle");
                    setMessage("");
                  }}
                  disabled={busy}
                  className="rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold text-text-main transition hover:bg-surface-2"
                >
                  {common.cancel}
                </button>
              </div>
            ) : null}
          </div>
        )}

        {message && stage !== "done" ? (
          <p
            role="status"
            className={`mt-3 rounded-xl px-4 py-3 text-sm font-medium ${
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
