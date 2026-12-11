"use client";

/**
 * Marketing consent toggles (CRM W4) — account preferences section.
 * Reads/writes /api/v1/public/account/consent; every toggle saves
 * immediately and the UI shows the server's returned state. Default
 * OFF; transactional order messages are unaffected.
 */
import { useEffect, useState } from "react";
import type { Locale } from "@/i18n/locale";
import type { ConsentChannel, ConsentState } from "@/customers/consent";

const STRINGS = {
  bn: {
    title: "অফার বার্তার পছন্দ",
    desc: "কোন চ্যানেলে অফার ও আপডেট পেতে চান বেছে নিন। অর্ডার ও ডেলিভারির প্রয়োজনীয় বার্তা সবসময় আসবে।",
    sms: "SMS অফার",
    email: "ইমেইল অফার",
    whatsapp: "WhatsApp অফার",
    push: "Push নোটিফিকেশন অফার",
    loading: "লোড হচ্ছে…",
    failed: "পছন্দ সেভ করা যায়নি — আবার চেষ্টা করুন।",
    loadFailed: "পছন্দ লোড করা যায়নি।",
  },
  en: {
    title: "Offer message preferences",
    desc: "Choose which channels may send you offers and updates. Essential order and delivery messages always arrive.",
    sms: "SMS offers",
    email: "Email offers",
    whatsapp: "WhatsApp offers",
    push: "Push notification offers",
    loading: "Loading…",
    failed: "Could not save your preference — please try again.",
    loadFailed: "Could not load your preferences.",
  },
} as const;

const CHANNELS: ConsentChannel[] = ["sms", "email", "whatsapp", "push"];

export default function MarketingConsentSection({ locale }: { locale: Locale }) {
  const s = STRINGS[locale];
  const [consent, setConsent] = useState<ConsentState | null>(null);
  const [busy, setBusy] = useState<ConsentChannel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/account/consent")
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as {
          data?: { consent?: ConsentState };
        } | null;
        if (!res.ok || !json?.data?.consent) throw new Error("load failed");
        if (!cancelled) setConsent(json.data.consent);
      })
      .catch(() => {
        if (!cancelled) setError(s.loadFailed);
      });
    return () => {
      cancelled = true;
    };
    // s.loadFailed is locale-stable for the mounted page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggle(channel: ConsentChannel, value: boolean) {
    if (!consent || busy) return;
    setBusy(channel);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/account/consent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [channel]: value }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { consent?: ConsentState };
      } | null;
      if (!res.ok || !json?.data?.consent) throw new Error("save failed");
      setConsent(json.data.consent);
    } catch {
      setError(s.failed);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.title}
    >
      <h2 className="text-base font-bold text-text-main">{s.title}</h2>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">{s.desc}</p>
      {consent === null && !error ? (
        <p className="mt-3 text-sm text-text-muted">{s.loading}</p>
      ) : consent ? (
        <ul className="mt-2 divide-y divide-border">
          {CHANNELS.map((channel) => (
            <li key={channel}>
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2.5">
                <span className="text-sm font-medium text-text-main">{s[channel]}</span>
                <input
                  type="checkbox"
                  checked={consent[channel]}
                  disabled={busy !== null}
                  onChange={(e) => toggle(channel, e.target.checked)}
                  className="h-5 w-5 shrink-0 accent-brand-600"
                />
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-rose-600 dark:text-rose-300">
          {error}
        </p>
      ) : null}
    </section>
  );
}
