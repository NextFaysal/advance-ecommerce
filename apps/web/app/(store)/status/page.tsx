/**
 * /status — public system status page (ADV-29 remainder, doc 23).
 *
 * Deliberately force-dynamic — the one storefront page that must NOT
 * be ISR-cached: every component state below was probed live at the
 * moment this page was requested (src/status/checks.ts).
 *
 * What this page deliberately does NOT show: uptime percentages and
 * incident history. No such records exist, and inventing them would
 * be fabrication — the note at the bottom says so in plain words.
 *
 * Language (doc 30, 2026-12-28 audit fix): renders in the visitor's
 * active locale only (cookie → store default, the about/contact
 * pattern). It used to stack Bangla and English together in both
 * modes and ignore the switcher entirely. Chrome from
 * src/status/strings.ts; component labels and probe details carry
 * {Bn, En} pairs in checks.ts and are picked by the same locale.
 */
import { getBusinessIdentity } from "@/identity/business-identity";
import { displayStoreName } from "@/identity/types";
import { interpolate, intlLocale, pick, type Locale } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import type { Metadata } from "next";
import { getSystemStatus, type ComponentState } from "@/status/checks";
import { STATUS_STRINGS, type StatusStrings } from "@/status/strings";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const [locale, identity] = await Promise.all([
    getRequestLocale(),
    getBusinessIdentity().catch(() => null),
  ]);
  const s = pick(locale, STATUS_STRINGS);
  const store = displayStoreName(identity?.storeName, locale);
  return {
    title: s.metaTitle,
    description: interpolate(s.metaDescription, { store }),
  };
}

const STATE_DOTS: Record<ComponentState | "degraded", string> = {
  operational: "bg-success",
  degraded: "bg-warning",
  down: "bg-danger",
  not_configured: "bg-slate-400",
};

function stateLabel(s: StatusStrings, state: ComponentState): string {
  switch (state) {
    case "operational":
      return s.stateOperational;
    case "degraded":
      return s.stateDegraded;
    case "down":
      return s.stateDown;
    case "not_configured":
      return s.stateNotConfigured;
  }
}

function overallLine(s: StatusStrings, overall: "operational" | "degraded" | "down"): string {
  switch (overall) {
    case "operational":
      return s.overallOperational;
    case "degraded":
      return s.overallDegraded;
    case "down":
      return s.overallDown;
  }
}

function formatCheckedAt(date: Date, locale: Locale): string {
  try {
    const formatter = new Intl.DateTimeFormat(intlLocale(locale), {
      timeZone: "Asia/Dhaka",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });
    if (locale !== "bn") return formatter.format(date);
    // bn-BD gives Bangla month/digits but keeps the Latin day-period
    // ("AM"/"PM") — swap it for the Bangla word so the line is
    // single-language.
    return formatter
      .formatToParts(date)
      .map((part) =>
        part.type === "dayPeriod"
          ? part.value.toUpperCase().startsWith("P")
            ? "অপরাহ্ণ"
            : "পূর্বাহ্ণ"
          : part.value,
      )
      .join("");
  } catch {
    return date.toISOString();
  }
}

export default async function StatusPage() {
  const [locale, status] = await Promise.all([getRequestLocale(), getSystemStatus()]);
  const s = pick(locale, STATUS_STRINGS);
  const overallDot = STATE_DOTS[status.overall];

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10">
      <h1 className="font-display text-2xl font-bold text-text-main">{s.heading}</h1>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">{s.intro}</p>

      {/* Overall line — computed from the component probes below. */}
      <section className="mt-6 flex items-center gap-3 rounded-2xl border border-border bg-card p-5 shadow-card">
        <span aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 rounded-full ${overallDot}`} />
        <p className="text-base font-bold text-text-main">{overallLine(s, status.overall)}</p>
      </section>

      <ul className="mt-6 space-y-3">
        {status.components.map((component) => {
          const detail = locale === "bn" ? component.detailBn : component.detailEn;
          return (
            <li
              key={component.key}
              className="rounded-2xl border border-border bg-card p-5 shadow-card"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATE_DOTS[component.state]}`}
                  />
                  <p className="text-sm font-bold text-text-main">
                    {locale === "bn" ? component.labelBn : component.labelEn}
                  </p>
                </div>
                <p className="text-right text-xs font-semibold text-text-main">
                  {stateLabel(s, component.state)}
                  <span className="block font-normal text-text-subtle">
                    {component.latencyMs} ms
                  </span>
                </p>
              </div>
              {detail ? (
                <p className="mt-2.5 text-sm leading-6 text-text-muted">{detail}</p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <p className="mt-6 text-xs leading-5 text-text-subtle">
        {interpolate(s.lastChecked, { when: formatCheckedAt(status.checkedAt, locale) })}
      </p>
      <p className="mt-2 text-xs leading-5 text-text-subtle">{s.honestyNote}</p>
    </main>
  );
}
