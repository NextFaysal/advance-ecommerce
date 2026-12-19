import type { Locale } from "@/i18n/locale";

/**
 * Shared locked-module panel for admin pages (W6 gating consistency,
 * 2026-12-19). One template for every paid add-on whose feature flag
 * is OFF — the marketing-mechanics/pharmacy lock card, generalised.
 *
 * Rule (Nazmul, dynamic sidebar 2026-12-09): flag OFF => the module
 * must not appear usable anywhere. The sidebar/command palette hide
 * the nav item; direct URL access renders THIS panel instead of the
 * module's forms/lists. Nothing is deleted — turning the flag ON
 * (Admin → Feature Flags, developer activation) restores the page.
 *
 * Server-safe (no hooks): pages check their flag server-side and
 * render this instead of mounting the module UI.
 */
const STRINGS: Record<
  Locale,
  { title: string; before: (moduleLabel: string) => string; after: string }
> = {
  bn: {
    title: "এই মডিউলটি লক করা আছে",
    before: (moduleLabel) =>
      `${moduleLabel} একটি পেইড অ্যাড-অন — এই ইনস্টলে এখন বন্ধ আছে। চালু করতে Admin → Feature Flags থেকে `,
    after: " সক্রিয় করুন।",
  },
  en: {
    title: "This module is locked",
    before: (moduleLabel) =>
      `${moduleLabel} is a paid add-on and is currently off for this install. To enable it, activate `,
    after: " from Admin → Feature Flags.",
  },
};

export function LockedModulePanel({
  locale,
  flagKey,
  moduleLabel,
}: {
  locale: Locale;
  /** Feature-flag key, e.g. "module.subscriptions". */
  flagKey: string;
  /** Localised module name, e.g. s.title from the page's strings. */
  moduleLabel: string;
}) {
  const s = STRINGS[locale];
  return (
    <div
      role="status"
      className="mt-6 rounded-2xl border border-border/60 bg-card p-8 text-center shadow-xs"
    >
      <p className="text-4xl" aria-hidden="true">
        🔒
      </p>
      <h2 className="mt-3 text-lg font-bold text-text-main">{s.title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-text-muted">
        {s.before(moduleLabel)}
        <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[13px] text-text-main">
          {flagKey}
        </code>
        {s.after}
      </p>
    </div>
  );
}
