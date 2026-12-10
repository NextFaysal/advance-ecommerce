"use client";

/**
 * Pay button/form for /pay/[token] — Agent 19. Client component.
 * Submits to POST /api/v1/public/pay/[token] (wave 2C dispatch): a
 * LIVE-configured gateway returns its real hosted-checkout URL and
 * this form sends the browser straight there (real money); otherwise
 * the response is the SANDBOX simulation and the warning panel shows
 * the server's warning in the visitor's active locale — no real
 * money moves and the link does not count as paid.
 */
import { useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { PAY_LINK_STRINGS, type PayLinkStrings } from "@/storefront-ux/pay-link-strings";

type PayState =
  | { phase: "idle" }
  | { phase: "submitting" }
  | { phase: "live"; redirectUrl: string; method: string }
  | { phase: "sandbox"; redirectUrl: string; method: string; warningBn: string; warningEn: string }
  | { phase: "error"; message: string };

const METHODS: ReadonlyArray<{
  key: string;
  labelKey: "payMethodBkash" | "payMethodNagad" | "payMethodCard";
}> = [
  { key: "bkash", labelKey: "payMethodBkash" },
  { key: "nagad", labelKey: "payMethodNagad" },
  { key: "sslcommerz", labelKey: "payMethodCard" },
];

export default function PayForm({ token }: { token: string }) {
  const { locale } = useLocale();
  const s: PayLinkStrings = pick(locale, PAY_LINK_STRINGS);
  const methodLabelOf = (key: string): string => {
    const found = METHODS.find((m) => m.key === key);
    return found ? s[found.labelKey] : key;
  };
  const [method, setMethod] = useState<string>("bkash");
  const [phone, setPhone] = useState("");
  const [state, setState] = useState<PayState>({ phase: "idle" });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState({ phase: "submitting" });
    try {
      const res = await fetch(`/api/v1/public/pay/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, phone }),
      });
      const body: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message =
          typeof body === "object" && body !== null && "error" in body
            ? String((body as { error: { message?: string } }).error.message ?? s.payStartFailedFallback)
            : s.payStartFailedFallback;
        setState({ phase: "error", message });
        return;
      }
      const data = (
        body as {
          data: {
            redirectUrl: string;
            method: string;
            live?: boolean;
            warningBn?: string;
            warningEn?: string;
          };
        }
      ).data;
      if (data.live) {
        // Real gateway: hand the browser to the gateway's own hosted
        // checkout. Payment counts only when the gateway confirms
        // server-side afterwards — this redirect alone proves nothing.
        setState({ phase: "live", redirectUrl: data.redirectUrl, method: data.method });
        window.location.assign(data.redirectUrl);
        return;
      }
      setState({
        phase: "sandbox",
        redirectUrl: data.redirectUrl,
        method: data.method,
        warningBn: data.warningBn ?? PAY_LINK_STRINGS.bn.paySandboxWarningFallback,
        warningEn: data.warningEn ?? PAY_LINK_STRINGS.en.paySandboxWarningFallback,
      });
    } catch {
      setState({ phase: "error", message: s.payNetworkError });
    }
  }

  return (
    <form onSubmit={submit} className="mt-5">
      <fieldset>
        <legend className="text-sm font-semibold">{s.payChooseMethod}</legend>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {METHODS.map((m) => (
            <label
              key={m.key}
              className={`cursor-pointer rounded-lg border px-2 py-2.5 text-center text-sm transition ${
                method === m.key
                  ? "border-brand-600 bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-600"
                  : "border-border bg-card text-text-main hover:border-brand-300"
              }`}
            >
              <input
                type="radio"
                name="method"
                value={m.key}
                checked={method === m.key}
                onChange={() => setMethod(m.key)}
                className="sr-only"
              />
              {s[m.labelKey]}
            </label>
          ))}
        </div>
      </fieldset>

      <label className="mt-4 block text-sm font-semibold" htmlFor="pay-phone">
        {s.payPhoneLabel}
      </label>
      <input
        id="pay-phone"
        inputMode="tel"
        autoComplete="tel"
        placeholder="01XXXXXXXXX"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-text-main"
        required
      />

      <button
        type="submit"
        disabled={state.phase === "submitting"}
        className="mt-4 w-full rounded-lg bg-brand-600 px-4 py-3 font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      >
        {state.phase === "submitting" ? s.paySubmitting : s.paySubmit}
      </button>

      {state.phase === "error" && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {state.message}
        </p>
      )}
      {state.phase === "live" && (
        <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <p className="font-semibold">{s.payLiveRedirectTitle}</p>
          <p className="mt-1">
            {interpolate(s.payLiveRedirectBody, { method: methodLabelOf(state.method) })}
          </p>
        </div>
      )}
      {state.phase === "sandbox" && (
        <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <p className="font-semibold">{s.paySandboxTitle}</p>
          <p className="mt-1">{locale === "en" ? state.warningEn : state.warningBn}</p>
          <p className="mt-1 break-all">
            {s.paySimulatedCheckout}: {state.redirectUrl} ({state.method})
          </p>
        </div>
      )}
    </form>
  );
}
