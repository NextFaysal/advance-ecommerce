"use client";

/**
 * Login + registration forms for /account (logged-out state).
 *
 * Sign-in methods (doc 22 ADV-15, spec §1):
 *  - OTP is PRIMARY: phone → 6-digit code → session. A first-time
 *    phone creates the account at verify (registration-by-OTP); the
 *    API's delivery meta is surfaced honestly — "queued" is shown as
 *    queued, and when the SMS resolver reports the sandbox fallback
 *    the form says no real SMS was sent (ডেমো মোড).
 *  - Password stays as the secondary method (and the only
 *    registration form — it claims the guest row for the phone).
 *    Its tab also hosts the forgot-password flow (E1): phone →
 *    the same login OTP → new password, via
 *    /auth/password/reset; the reset copy comes from COMMON_STRINGS
 *    (useLocale().t), the rest of this file's copy predates the
 *    dictionary wiring; wave C (2026-12-28) wired it to
 *    auth-strings.ts so English mode is fully English.
 *    Since audit wave F1b the claim needs phone-ownership proof:
 *    when the phone already has a guest row, the register form's
 *    OTP code (requested through the same OTP endpoint) must
 *    accompany the password submission; a brand-new phone needs
 *    no code. The API failure stays generic either way.
 *  - Google renders ONLY when the server says it is configured
 *    (googleEnabled prop from the /account server page) — an
 *    unconfigured install shows no dead button.
 *  - Facebook likewise (facebookEnabled prop) — it needs its own
 *    Meta app credentials (auth.facebook.* in Settings), separate
 *    from any Page/WhatsApp configuration.
 * Errors shown are the API's generic messages — the API never
 * reveals whether a phone number is registered.
 *
 * Presentation (2026-12-09 redesign): the three methods are one
 * segmented tab control (OTP / password / create account — a thin
 * mapping over the same mode+method state), the OTP code is entered
 * in segmented digit boxes over the same otpCode state, notices use
 * the semantic soft tokens (dark-safe), and submit buttons carry a
 * spinner while busy. Flows, endpoints, payloads and copy are
 * unchanged from the previous layout.
 */
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { AUTH_STRINGS, type AuthStrings } from "./auth-strings";

const inputCls =
  "h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-base text-text-main outline-none transition placeholder:text-text-subtle focus:border-ring focus:ring-2 focus:ring-ring/30 sm:text-sm";
const labelCls = "mb-1.5 block text-sm font-medium text-text-main";
const tabBaseCls =
  "flex h-11 items-center justify-center gap-1.5 rounded-xl px-1 text-[13px] font-semibold transition sm:text-sm";
const tabActiveCls = "bg-card text-primary-strong shadow-sm ring-1 ring-border";
const tabIdleCls = "text-text-muted hover:text-text-main";

interface ApiResult {
  ok: boolean;
  message?: string;
  data?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  details?: Record<string, unknown>;
}

async function postJsonDetailed(
  path: string,
  payload: unknown,
  s: AuthStrings,
): Promise<ApiResult> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => null)) as {
      data?: Record<string, unknown>;
      meta?: Record<string, unknown>;
      error?: { message?: string; details?: Record<string, unknown> };
    } | null;
    if (res.ok) return { ok: true, data: json?.data, meta: json?.meta };
    return {
      ok: false,
      message: json?.error?.message ?? s.genericError,
      details: json?.error?.details,
    };
  } catch {
    return { ok: false, message: s.networkError };
  }
}

async function postJson(
  path: string,
  payload: unknown,
  s: AuthStrings,
): Promise<{ ok: boolean; message?: string }> {
  const r = await postJsonDetailed(path, payload, s);
  return { ok: r.ok, message: r.message };
}

/** Inline notice in the semantic soft-token palette (flips with
 *  dark mode, unlike the raw emerald/amber/rose classes used
 *  before). Errors keep role="alert", as before. */
function Notice({
  tone,
  children,
}: {
  tone: "success" | "warning" | "error";
  children: ReactNode;
}) {
  const styles = {
    success: "bg-success-soft text-success-solid",
    warning: "bg-warning-soft text-warning-solid",
    error: "bg-danger-soft text-danger",
  } as const;
  const icons: Record<typeof tone, IconName> = {
    success: "check",
    warning: "info",
    error: "alert",
  };
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={`flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm font-medium ${styles[tone]}`}
    >
      <Icon name={icons[tone]} size={18} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Gradient submit button with the busy spinner; busyLabel is the
 *  localized "please wait" copy. */
function PrimaryButton({
  busy,
  busyLabel,
  disabled,
  onClick,
  type = "submit",
  children,
}: {
  busy: boolean;
  busyLabel: string;
  disabled?: boolean;
  onClick?: () => void;
  type?: "submit" | "button";
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={busy || disabled}
      aria-busy={busy}
      className="brand-gradient flex h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white shadow-md transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 motion-safe:active:scale-[0.99]"
    >
      {busy ? (
        <>
          <Icon name="spinner" size={18} className="animate-spin motion-reduce:animate-none" />
          {busyLabel}
        </>
      ) : (
        children
      )}
    </button>
  );
}

/**
 * Segmented 6-digit code entry over a single string state — the
 * boxes are a presentation layer only: typing, backspace,
 * arrow keys and paste all write the same `value` the single
 * field held before, and the first box keeps the form label's
 * htmlFor target + the one-time-code autocomplete.
 */
function OtpBoxes({
  value,
  onChange,
  firstInputId,
  s,
}: {
  value: string;
  onChange: (next: string) => void;
  firstInputId: string;
  s: AuthStrings;
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? "");

  function focusBox(i: number) {
    refs.current[Math.max(0, Math.min(5, i))]?.focus();
  }

  function handleChange(i: number, raw: string) {
    const d = raw.replace(/[^\d]/g, "");
    if (d.length > 1) {
      // A multi-digit write into one box (fast typing / autofill):
      // spread the digits forward from this box.
      onChange((value.slice(0, i) + d).slice(0, 6));
      focusBox(i + d.length);
      return;
    }
    const next = digits.slice();
    next[i] = d;
    onChange(next.join(""));
    if (d) focusBox(i + 1);
  }

  function handleKeyDown(i: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[i] && i > 0) focusBox(i - 1);
    else if (e.key === "ArrowLeft") focusBox(i - 1);
    else if (e.key === "ArrowRight") focusBox(i + 1);
  }

  function handlePaste(e: React.ClipboardEvent) {
    const text = e.clipboardData.getData("text").replace(/[^\d]/g, "").slice(0, 6);
    if (text) {
      e.preventDefault();
      onChange(text);
      focusBox(text.length);
    }
  }

  return (
    <div className="flex gap-2 sm:gap-2.5" onPaste={handlePaste} role="group" aria-label={s.otpGroupLabel}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          id={i === 0 ? firstInputId : undefined}
          aria-label={interpolate(s.otpDigitLabel, { n: i + 1 })}
          className="h-14 min-w-0 flex-1 rounded-xl border border-border bg-bg-app text-center font-display text-xl font-bold text-text-main outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
          value={d}
          onChange={(e) => handleChange(i, e.target.value)}
          onKeyDown={(e) => handleKeyDown(i, e)}
          onFocus={(e) => e.target.select()}
          type="text"
          inputMode="numeric"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          required
        />
      ))}
    </div>
  );
}

type AuthTab = "otp" | "password" | "register";

const AUTH_TABS: Array<{
  id: AuthTab;
  labelKey: "tabOtp" | "tabPassword" | "tabRegister";
  icon: IconName;
}> = [
  { id: "otp", labelKey: "tabOtp", icon: "phone" },
  { id: "password", labelKey: "tabPassword", icon: "shield" },
  { id: "register", labelKey: "tabRegister", icon: "user" },
];

export default function AuthForms({
  googleEnabled = false,
  facebookEnabled = false,
}: {
  googleEnabled?: boolean;
  facebookEnabled?: boolean;
}) {
  const router = useRouter();
  const { t, locale } = useLocale();
  const s = pick(locale, AUTH_STRINGS);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [method, setMethod] = useState<"otp" | "password">("otp");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // OTP flow state.
  const [otpStep, setOtpStep] = useState<"phone" | "code">("phone");
  const [otpCode, setOtpCode] = useState("");
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpSimulated, setOtpSimulated] = useState(false);

  // Forgot-password reset state (E1): a sub-view of the password
  // tab. The code is the ordinary login OTP (same request endpoint,
  // same verify machinery server-side); only the final submit
  // differs — it sets a new password instead of just logging in.
  const [pwView, setPwView] = useState<"login" | "reset">("login");
  const [resetStep, setResetStep] = useState<"phone" | "code">("phone");
  const [resetCode, setResetCode] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [resetSimulated, setResetSimulated] = useState(false);

  // Register-claim OTP state (F1b): only needed when the register
  // phone already has a guest row — the form cannot know that (the
  // API never reveals it), so the code field is offered to everyone
  // with copy explaining exactly when it is required.
  const [regOtpCode, setRegOtpCode] = useState("");
  const [regOtpNotice, setRegOtpNotice] = useState<string | null>(null);
  const [regOtpSimulated, setRegOtpSimulated] = useState(false);

  // The segmented control is a view over mode+method: "register"
  // is its own tab, OTP/password are the two login methods.
  const activeTab: AuthTab = mode === "register" ? "register" : method;
  function selectTab(tab: AuthTab) {
    setError(null);
    setPwView("login");
    if (tab === "register") {
      setMode("register");
    } else {
      setMode("login");
      setMethod(tab);
    }
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const result =
      mode === "login"
        ? await postJson("/api/v1/public/account/login", { phone, password }, s)
        : await postJson(
            "/api/v1/public/account/register",
            {
              name,
              phone,
              email,
              password,
              ...(regOtpCode.length === 6 ? { otpCode: regOtpCode } : {}),
            },
            s,
          );
    setBusy(false);
    if (result.ok) {
      router.refresh();
    } else {
      setError(result.message ?? s.tryAgain);
    }
  }

  async function requestRegisterOtp() {
    setError(null);
    setRegOtpNotice(null);
    setBusy(true);
    const result = await postJsonDetailed("/api/v1/public/account/auth/otp/request", { phone }, s);
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? s.codeSendFailed);
      return;
    }
    if (result.data?.sent !== true) {
      setError(s.codeUnavailable);
      return;
    }
    setRegOtpSimulated(result.meta?.deliveryMode === "simulated");
    setRegOtpNotice(s.codeQueued);
  }

  async function requestOtp() {
    setError(null);
    setOtpNotice(null);
    setBusy(true);
    const result = await postJsonDetailed("/api/v1/public/account/auth/otp/request", { phone }, s);
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? s.codeSendFailed);
      return;
    }
    if (result.data?.sent !== true) {
      setError(s.codeUnavailable);
      return;
    }
    // Honest delivery state from the API meta: the code is QUEUED,
    // and in simulated mode no real SMS leaves the platform at all.
    setOtpSimulated(result.meta?.deliveryMode === "simulated");
    setOtpNotice(s.codeQueued);
    setOtpCode("");
    setOtpStep("code");
  }

  async function verifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const result = await postJsonDetailed(
      "/api/v1/public/account/auth/otp/verify",
      { phone, code: otpCode },
      s,
    );
    setBusy(false);
    if (result.ok) {
      router.refresh();
      return;
    }
    const left = result.details?.attemptsLeft;
    setError(
      typeof left === "number"
        ? `${result.message ?? s.codeWrong} ${interpolate(s.attemptsLeft, { left })}`
        : (result.message ?? s.codeWrongRetry),
    );
  }

  async function requestResetOtp() {
    setError(null);
    setResetNotice(null);
    setBusy(true);
    const result = await postJsonDetailed("/api/v1/public/account/auth/otp/request", { phone }, s);
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? t.resetGenericError);
      return;
    }
    if (result.data?.sent !== true) {
      setError(t.resetGenericError);
      return;
    }
    // Same honest delivery meta as the login OTP flow: queued is
    // queued, and simulated mode means no real SMS left.
    setResetSimulated(result.meta?.deliveryMode === "simulated");
    setResetNotice(t.resetCodeSent);
    setResetCode("");
    setResetStep("code");
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const result = await postJsonDetailed(
      "/api/v1/public/account/auth/password/reset",
      { phone, code: resetCode, newPassword: resetPassword },
      s,
    );
    setBusy(false);
    if (result.ok) {
      router.refresh();
    } else {
      setError(result.message ?? t.resetGenericError);
    }
  }

  return (
    <div>
      <div className="mb-6 grid grid-cols-3 gap-1 rounded-2xl bg-surface-2 p-1.5" role="tablist" aria-label={s.tablistLabel}>
        {AUTH_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => selectTab(tab.id)}
            className={`${tabBaseCls} ${activeTab === tab.id ? tabActiveCls : tabIdleCls}`}
          >
            <Icon name={tab.icon} size={16} className="shrink-0 max-[399px]:hidden" />
            {s[tab.labelKey]}
          </button>
        ))}
      </div>

      {mode === "login" ? (
        <>
          {method === "otp" ? (
            <div className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="acc-phone-otp">{s.mobileNumber} *</label>
                <input
                  id="acc-phone-otp"
                  className={`${inputCls} disabled:opacity-70`}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="01XXXXXXXXX"
                  disabled={otpStep === "code"}
                />
                <p className="mt-1.5 text-xs leading-5 text-text-muted">
                  {s.otpNewAccountNote}
                </p>
              </div>

              {otpStep === "code" ? (
                <form onSubmit={verifyOtp} className="space-y-4">
                  <div>
                    <label className={labelCls} htmlFor="acc-otp-code">{s.codeLabel} *</label>
                    <OtpBoxes value={otpCode} onChange={setOtpCode} firstInputId="acc-otp-code" s={s} />
                  </div>
                  {otpNotice ? <Notice tone="success">{otpNotice}</Notice> : null}
                  {otpSimulated ? (
                    <Notice tone="warning">
                      {s.demoMode}
                    </Notice>
                  ) : null}
                  {error ? <Notice tone="error">{error}</Notice> : null}
                  <PrimaryButton busy={busy} busyLabel={s.pleaseWait} disabled={otpCode.length !== 6}>
                    {s.verifyLogin}
                  </PrimaryButton>
                  <div className="flex items-center justify-between text-sm">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { setOtpStep("phone"); setError(null); setOtpNotice(null); }}
                      className="inline-flex min-h-11 items-center font-semibold text-primary-strong hover:underline disabled:opacity-60"
                    >
                      {s.changeNumber}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={requestOtp}
                      className="inline-flex min-h-11 items-center font-semibold text-primary-strong hover:underline disabled:opacity-60"
                    >
                      {s.resendCode}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {error ? <Notice tone="error">{error}</Notice> : null}
                  <PrimaryButton type="button" busy={busy} busyLabel={s.pleaseWait} disabled={phone.trim() === ""} onClick={requestOtp}>
                    {s.sendOtp}
                  </PrimaryButton>
                </>
              )}
            </div>
          ) : pwView === "reset" ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-bold text-text-main">{t.resetPasswordTitle}</h3>
                <p className="mt-1 text-sm leading-6 text-text-muted">{t.resetPasswordDesc}</p>
              </div>
              <div>
                <label className={labelCls} htmlFor="acc-phone-reset">{t.resetPhoneLabel} *</label>
                <input
                  id="acc-phone-reset"
                  className={`${inputCls} disabled:opacity-70`}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="01XXXXXXXXX"
                  disabled={resetStep === "code"}
                />
              </div>

              {resetStep === "code" ? (
                <form onSubmit={submitReset} className="space-y-4">
                  <div>
                    <label className={labelCls} htmlFor="acc-reset-code">{t.resetCodeLabel} *</label>
                    <OtpBoxes value={resetCode} onChange={setResetCode} firstInputId="acc-reset-code" s={s} />
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="acc-reset-password">{t.resetNewPasswordLabel} *</label>
                    <input
                      id="acc-reset-password"
                      className={inputCls}
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      required
                      type="password"
                      autoComplete="new-password"
                      placeholder="••••••••"
                    />
                    <p className="mt-1.5 text-xs leading-5 text-text-muted">{t.resetPolicyHint}</p>
                  </div>
                  {resetNotice ? <Notice tone="success">{resetNotice}</Notice> : null}
                  {resetSimulated ? <Notice tone="warning">{t.resetSimulated}</Notice> : null}
                  {error ? <Notice tone="error">{error}</Notice> : null}
                  <PrimaryButton busy={busy} busyLabel={s.pleaseWait} disabled={resetCode.length !== 6 || resetPassword.length < 8}>
                    {t.resetSubmit}
                  </PrimaryButton>
                  <div className="flex items-center justify-between text-sm">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { setResetStep("phone"); setError(null); setResetNotice(null); }}
                      className="inline-flex min-h-11 items-center font-semibold text-primary-strong hover:underline disabled:opacity-60"
                    >
                      {t.resetChangeNumber}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={requestResetOtp}
                      className="inline-flex min-h-11 items-center font-semibold text-primary-strong hover:underline disabled:opacity-60"
                    >
                      {t.resetResend}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {error ? <Notice tone="error">{error}</Notice> : null}
                  <PrimaryButton type="button" busy={busy} busyLabel={s.pleaseWait} disabled={phone.trim() === ""} onClick={requestResetOtp}>
                    {t.resetSendCode}
                  </PrimaryButton>
                </>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => { setPwView("login"); setError(null); }}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-primary-strong hover:underline disabled:opacity-60"
              >
                {t.resetBack}
              </button>
            </div>
          ) : (
            <form onSubmit={submitPassword} className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="acc-phone">{s.mobileNumber} *</label>
                <input id="acc-phone" className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} required type="tel" inputMode="tel" autoComplete="tel" placeholder="01XXXXXXXXX" />
              </div>
              <div>
                <label className={labelCls} htmlFor="acc-password">{s.passwordLabel} *</label>
                <input id="acc-password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} required type="password" autoComplete="current-password" placeholder={s.passwordPlaceholder} />
              </div>
              {error ? <Notice tone="error">{error}</Notice> : null}
              <PrimaryButton busy={busy} busyLabel={s.pleaseWait}>{s.loginButton}</PrimaryButton>
              <div className="text-right">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { setPwView("reset"); setError(null); setResetStep("phone"); setResetNotice(null); }}
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-primary-strong hover:underline disabled:opacity-60"
                >
                  {t.forgotPassword}
                </button>
              </div>
            </form>
          )}

          {googleEnabled || facebookEnabled ? (
            <>
              <div className="my-5 flex items-center gap-3 text-xs font-medium text-text-muted">
                <span className="h-px flex-1 bg-border" />
                {s.orDivider}
                <span className="h-px flex-1 bg-border" />
              </div>
              <div className="space-y-3">
                {googleEnabled ? (
                  <a
                    href="/api/v1/public/account/auth/google/start"
                    className="flex h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-border bg-card text-sm font-semibold text-text-main shadow-sm transition hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <span aria-hidden="true" className="text-base font-bold text-primary-strong">G</span>
                    {s.googleLogin}
                  </a>
                ) : null}
                {facebookEnabled ? (
                  <a
                    href="/api/v1/public/account/auth/facebook/start"
                    className="flex h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-border bg-card text-sm font-semibold text-text-main shadow-sm transition hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <span aria-hidden="true" className="text-base font-bold" style={{ color: "#1877F2" }}>f</span>
                    {s.facebookLogin}
                  </a>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      ) : (
        <form onSubmit={submitPassword} className="space-y-4">
          <div>
            <label className={labelCls} htmlFor="acc-name">{s.nameLabel} *</label>
            <input id="acc-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" placeholder={s.namePlaceholder} />
          </div>
          <div>
            <label className={labelCls} htmlFor="acc-phone-reg">{s.mobileNumber} *</label>
            <input id="acc-phone-reg" className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} required type="tel" inputMode="tel" autoComplete="tel" placeholder="01XXXXXXXXX" />
            <p className="mt-1.5 text-xs leading-5 text-text-muted">
              {s.registerGuestNote}
            </p>
          </div>
          <div>
            <label className={labelCls} htmlFor="acc-email">{s.emailOptional}</label>
            <input id="acc-email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" placeholder="you@example.com" />
          </div>
          <div>
            <label className={labelCls} htmlFor="acc-password-reg">{s.passwordLabel} *</label>
            <input id="acc-password-reg" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} required type="password" autoComplete="new-password" placeholder={s.passwordMinPlaceholder} />
          </div>
          <div>
            <label className={labelCls} htmlFor="acc-otp-reg">{s.verifyCodeLabel}</label>
            <div className="flex gap-2">
              <input
                id="acc-otp-reg"
                className={`${inputCls} text-center font-display text-lg font-bold tracking-[0.35em]`}
                value={regOtpCode}
                onChange={(e) => setRegOtpCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="------"
              />
              <button
                type="button"
                disabled={busy || phone.trim() === ""}
                onClick={requestRegisterOtp}
                className="h-12 shrink-0 rounded-xl border border-border bg-card px-4 text-sm font-semibold text-text-main shadow-sm transition hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60"
              >
                {s.sendCode}
              </button>
            </div>
            <p className="mt-1.5 text-xs leading-5 text-text-muted">
              {s.claimNote}
            </p>
            {regOtpNotice ? (
              <div className="mt-2">
                <Notice tone="success">{regOtpNotice}</Notice>
              </div>
            ) : null}
            {regOtpSimulated ? (
              <div className="mt-2">
                <Notice tone="warning">
                  {s.demoMode}
                </Notice>
              </div>
            ) : null}
          </div>

          {error ? <Notice tone="error">{error}</Notice> : null}

          <PrimaryButton busy={busy} busyLabel={s.pleaseWait}>{s.createAccount}</PrimaryButton>
          <p className="text-xs leading-5 text-text-muted">
            {s.noPasswordNoteBefore} <span className="font-semibold text-text-main">{s.loginTabWord}</span>{" "}
            {s.noPasswordNoteAfter}
          </p>
        </form>
      )}

      <p className="mt-5 text-xs leading-5 text-text-muted">
        {s.footerNoteBefore}{" "}
        <a href="/contact" className="font-semibold text-primary-strong hover:underline">{s.contactWord}</a>{" "}
        {s.footerNoteAfter}
      </p>
    </div>
  );
}
