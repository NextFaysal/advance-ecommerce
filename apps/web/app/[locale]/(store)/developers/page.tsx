/**
 * /developers — design & development credit page (owner request
 * 2027-01-01). The footer bottom bar links here ("Design &
 * Development: Faysal Molla", hideable per install via
 * `general.show_developer_credit`).
 *
 * Two halves:
 *  1. Developer profile — Faysal Molla, Founder at Qosprey
 *     (facts from https://faysalmolla.me/, verified 2027-01-01).
 *  2. API documentation for developers — rendered server-side from
 *     API_ROUTE_REGISTRY (src/platform/openapi.ts), the same source
 *     as /api/openapi.json, so the list never drifts from the code.
 *     Only public + partner operations are listed; admin operations
 *     are NOT enumerated here (they require an authenticated admin
 *     session with permission checks — noted generically), and
 *     includeInSpec:false entries (webhooks/callbacks/probes) are
 *     excluded exactly as in the published spec.
 *
 * Locale chrome via STRINGS (stores/brands pattern); endpoint
 * summaries are developer-facing English from the registry and
 * render verbatim in both locales. ISR + force-static like the
 * other store landings.
 */
import type { Metadata } from "next";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { DigitText } from "@/components/ui/numerals";
import {
  FALLBACK_LOCALE,
  interpolate,
  localePath,
  normalizeLocale,
  pick,
  type Locale,
} from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { serializeJsonLd, siteBaseUrl } from "@/seo/json-ld";
import { API_ROUTE_REGISTRY, type ApiRouteEntry } from "@/platform/openapi";
import { DEVELOPER_NAME, DEVELOPER_WEBSITE } from "@/storefront-shell/DeveloperCredit";

const STRINGS = {
  bn: {
    metaTitle: "ডিজাইন ও ডেভেলপমেন্ট — Faysal Molla",
    metaDescription:
      "এই স্টোরের ডিজাইন ও ডেভেলপমেন্ট করেছেন Faysal Molla (Founder, Qosprey)। ডেভেলপারদের জন্য API ডকুমেন্টেশনসহ।",
    home: "হোম",
    developers: "ডেভেলপার",
    heroKicker: "ডিজাইন ও ডেভেলপমেন্ট",
    heroTitle: "Faysal Molla",
    heroRole: "Founder, Qosprey · Full-stack JavaScript ও AI ডেভেলপার",
    heroIntro:
      "এই অনলাইন স্টোরের ডিজাইন ও ডেভেলপমেন্ট করেছেন Faysal Molla। বাংলাদেশ-প্রথম ই-কমার্স সিস্টেম — বাংলা/English, মোবাইল-প্রথম চেকআউট, bKash/Nagad পেমেন্ট আর কুরিয়ারসহ — পুরোটাই তাঁর তৈরি।",
    websiteCta: "ডেভেলপারের ওয়েবসাইট দেখুন",
    aboutTitle: "ডেভেলপার সম্পর্কে",
    aboutBody:
      "Faysal Molla খুলনা, বাংলাদেশ থেকে কাজ করেন এবং বিশ্বজুড়ে ক্লায়েন্টদের জন্য ওয়েব ও AI প্রোডাক্ট বানান। ২০২২ সাল থেকে ওয়েব ডেভেলপমেন্ট, ২০২৫-এর শুরু থেকে AI নিয়ে কাজ করছেন। ২০২৩ সালের জানুয়ারিতে তিনি Qosprey প্রতিষ্ঠা করেন। এখন পর্যন্ত ১৩টি প্রোডাক্ট ও ওয়েবসাইট শিপ করেছেন। মূল স্ট্যাক: MERN, Next.js ও TypeScript।",
    factLocation: "অবস্থান",
    factLocationValue: "খুলনা, বাংলাদেশ (বিশ্বজুড়ে কাজ করেন)",
    factCompany: "কোম্পানি",
    factCompanyValue: "Qosprey — Founder (জানুয়ারি ২০২৩ থেকে)",
    factStack: "স্ট্যাক",
    factStackValue: "MERN · Next.js · TypeScript · AI",
    factShipped: "শিপ করা প্রোডাক্ট",
    factShippedValue: "১৩টি প্রোডাক্ট ও ওয়েবসাইট",
    creditTitle: "এই স্টোরের ক্রেডিট",
    creditBody:
      "স্টোরফ্রন্টের ডিজাইন, অ্যাডমিন ড্যাশবোর্ড, পেমেন্ট/কুরিয়ার ইন্টিগ্রেশন আর নিচের API — সবকিছুর ডিজাইন ও ডেভেলপমেন্ট Faysal Molla-র। Footer-এর ক্রেডিট লেখাটি এই পেজেই নিয়ে আসে।",
    apiTitle: "ডেভেলপারদের জন্য API ডকুমেন্টেশন",
    apiIntro:
      "নিচে পাবলিক ও পার্টনার API-র তালিকা — সরাসরি সিস্টেমের OpenAPI স্পেসিফিকেশন থেকে তৈরি, তাই সবসময় হালনাগাদ। পূর্ণ মেশিন-রিডেবল স্পেক পাবেন /api/openapi.json-এ।",
    apiBaseUrl: "Base URL",
    apiSpecLink: "OpenAPI স্পেক (JSON) খুলুন",
    apiAuthTitle: "অথেনটিকেশন",
    apiAuthPublic:
      "Public endpoint-এ কোনো সেশন লাগে না (কিছু endpoint সাইন-ইন করা কাস্টমারের নিজের ডেটার জন্য, customer session cookie দিয়ে)।",
    apiAuthPartner:
      "Partner endpoint-এ scoped Bearer API key লাগে — দোকানের অ্যাডমিন থেকে key নিতে হয়।",
    apiAuthAdmin:
      "Admin API এই তালিকায় নেই — সেগুলোতে authenticated admin session ও permission check লাগে, শুধু দোকানের অনুমোদিত স্টাফদের জন্য।",
    apiCount: "{count}টি endpoint",
    apiPublicGroup: "Public API",
    apiPartnerGroup: "Partner API (API key লাগবে)",
    apiSummaryNote: "Endpoint-এর বিবরণ ডেভেলপারদের জন্য English-এ দেওয়া।",
  },
  en: {
    metaTitle: "Design & Development — Faysal Molla",
    metaDescription:
      "This store was designed and developed by Faysal Molla (Founder, Qosprey). Includes API documentation for developers.",
    home: "Home",
    developers: "Developers",
    heroKicker: "Design & Development",
    heroTitle: "Faysal Molla",
    heroRole: "Founder, Qosprey · Full-stack JavaScript & AI developer",
    heroIntro:
      "This online store was designed and developed by Faysal Molla — a Bangladesh-first commerce system with Bangla/English, phone-first checkout, bKash/Nagad payments and courier integration, built end to end by him.",
    websiteCta: "Visit the developer's website",
    aboutTitle: "About the developer",
    aboutBody:
      "Faysal Molla is based in Khulna, Bangladesh and builds web and AI products for clients worldwide. He has worked in web development since 2022 and with AI since early 2025. In January 2023 he founded Qosprey. So far he has shipped 13 products and websites. Core stack: MERN, Next.js and TypeScript.",
    factLocation: "Location",
    factLocationValue: "Khulna, Bangladesh (working worldwide)",
    factCompany: "Company",
    factCompanyValue: "Qosprey — Founder (since January 2023)",
    factStack: "Stack",
    factStackValue: "MERN · Next.js · TypeScript · AI",
    factShipped: "Shipped",
    factShippedValue: "13 products & websites",
    creditTitle: "Credit for this store",
    creditBody:
      "The storefront design, admin dashboard, payment/courier integrations and the API below were all designed and developed by Faysal Molla. The footer credit line leads to this page.",
    apiTitle: "API documentation for developers",
    apiIntro:
      "The public and partner APIs are listed below — generated directly from the system's OpenAPI specification, so the list is always current. The full machine-readable spec is at /api/openapi.json.",
    apiBaseUrl: "Base URL",
    apiSpecLink: "Open the OpenAPI spec (JSON)",
    apiAuthTitle: "Authentication",
    apiAuthPublic:
      "Public endpoints need no session (a few serve the signed-in customer's own data via the customer session cookie).",
    apiAuthPartner:
      "Partner endpoints need a scoped Bearer API key, issued by the store admin.",
    apiAuthAdmin:
      "The Admin API is not listed here — it requires an authenticated admin session with permission checks and is for the store's authorised staff only.",
    apiCount: "{count} endpoints",
    apiPublicGroup: "Public API",
    apiPartnerGroup: "Partner API (API key required)",
    apiSummaryNote: "Endpoint summaries are written in English for developers.",
  },
} satisfies Record<Locale, Record<string, string>>;

function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export const revalidate = 300;
export const dynamic = "force-static";

export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  return {
    title: s.metaTitle,
    description: s.metaDescription,
    alternates: localeAlternates(locale, "/developers"),
    openGraph: {
      title: s.metaTitle,
      description: s.metaDescription,
      type: "website",
      url: localePath(locale, "/developers"),
    },
  };
}

/** Group key: the segment after /api/v1/public/ (account, products…)
 *  or the partner surface as one group. */
function groupKey(entry: ApiRouteEntry): string {
  const parts = entry.path.split("/").filter(Boolean);
  // ["api","v1","public","account",...] | ["api","v1","partner",...]
  return parts[3] ?? parts[2] ?? "api";
}

function groupEntries(entries: ApiRouteEntry[]): Array<{ key: string; items: ApiRouteEntry[] }> {
  const groups = new Map<string, ApiRouteEntry[]>();
  for (const entry of entries) {
    const key = groupKey(entry);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({ key, items }));
}

const METHOD_STYLES: Record<ApiRouteEntry["method"], string> = {
  GET: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  POST: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300",
  PATCH: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  PUT: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  DELETE: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300",
};

function EndpointGroups({
  groups,
  locale,
  countLabel,
}: {
  groups: Array<{ key: string; items: ApiRouteEntry[] }>;
  locale: Locale;
  countLabel: string;
}) {
  return (
    <div className="mt-4 space-y-3">
      {groups.map((group) => (
        <details
          key={group.key}
          className="overflow-hidden rounded-2xl border border-border bg-card"
        >
          <summary className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 font-semibold capitalize text-text-main">
            <span>{group.key.replace(/-/g, " ")}</span>
            <span className="text-xs font-normal text-text-muted">
              <DigitText text={interpolate(countLabel, { count: group.items.length })} />
            </span>
          </summary>
          <ul className="divide-y divide-border border-t border-border">
            {group.items.map((entry) => (
              <li
                key={`${entry.method} ${entry.path}`}
                className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-3"
              >
                <span
                  className={`inline-flex w-fit shrink-0 rounded-md px-2 py-0.5 font-mono text-xs font-bold ${METHOD_STYLES[entry.method]}`}
                >
                  {entry.method}
                </span>
                <span className="min-w-0">
                  <code className="break-all font-mono text-sm text-text-main">{entry.path}</code>
                  <span className="mt-0.5 block text-sm leading-6 text-text-muted">
                    {entry.summary.replace(/<redacted>/g, "API")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ))}
      <span className="sr-only">{locale}</span>
    </div>
  );
}

export default function DevelopersPage({ params }: { params: { locale: string } }) {
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  const baseUrl = siteBaseUrl();

  const publicEntries = API_ROUTE_REGISTRY.filter(
    (e) => e.includeInSpec && e.auth === "public",
  );
  const partnerEntries = API_ROUTE_REGISTRY.filter(
    (e) => e.includeInSpec && e.auth === "partner",
  );

  const personJsonLd = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: DEVELOPER_NAME,
    jobTitle: "Founder, Qosprey — Full-stack JavaScript & AI developer",
    url: DEVELOPER_WEBSITE,
    address: { "@type": "PostalAddress", addressLocality: "Khulna", addressCountry: "BD" },
    worksFor: { "@type": "Organization", name: "Qosprey", foundingDate: "2023-01" },
  };

  const facts = [
    { label: s.factLocation, value: s.factLocationValue },
    { label: s.factCompany, value: s.factCompanyValue },
    { label: s.factStack, value: s.factStackValue },
    { label: s.factShipped, value: s.factShippedValue },
  ];

  return (
    <main className="mx-auto min-w-0 max-w-[1440px] px-4 py-6 sm:px-6 lg:py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(personJsonLd) }}
      />
      <Breadcrumbs
        items={[
          { label: s.home, href: localePath(locale, "/") },
          { label: s.developers },
        ]}
      />

      {/* Hero — developer credit */}
      <section className="mt-4 rounded-3xl border border-border bg-card px-5 py-8 sm:px-8">
        <p className="text-xs font-bold uppercase tracking-wider text-primary-strong">
          {s.heroKicker}
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold text-text-main sm:text-4xl">
          {s.heroTitle}
        </h1>
        <p className="mt-1 text-base font-medium text-text-muted">{s.heroRole}</p>
        <p className="mt-4 max-w-3xl leading-7 text-text-muted">{s.heroIntro}</p>
        <a
          href={DEVELOPER_WEBSITE}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-5 inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90"
        >
          {s.websiteCta} — faysalmolla.me ↗
        </a>
      </section>

      {/* About + facts */}
      <section className="mt-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div className="rounded-3xl border border-border bg-card px-5 py-6 sm:px-8">
          <h2 className="font-display text-xl font-bold text-text-main">{s.aboutTitle}</h2>
          <p className="mt-3 leading-7 text-text-muted">{s.aboutBody}</p>
          <h3 className="mt-6 font-display text-lg font-bold text-text-main">{s.creditTitle}</h3>
          <p className="mt-2 leading-7 text-text-muted">{s.creditBody}</p>
        </div>
        <dl className="h-fit rounded-3xl border border-border bg-card px-5 py-6 sm:px-8">
          {facts.map((fact) => (
            <div key={fact.label} className="border-b border-border py-3 first:pt-0 last:border-0 last:pb-0">
              <dt className="text-xs font-bold uppercase tracking-wider text-text-subtle">
                {fact.label}
              </dt>
              <dd className="mt-1 font-medium text-text-main">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* API documentation */}
      <section className="mt-10">
        <h2 className="font-display text-2xl font-bold text-text-main">{s.apiTitle}</h2>
        <p className="mt-2 max-w-3xl leading-7 text-text-muted">{s.apiIntro}</p>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl border border-border bg-card px-4 py-3 text-sm">
          <span className="text-text-muted">
            {s.apiBaseUrl}:{" "}
            <code className="break-all font-mono font-semibold text-text-main">{baseUrl}</code>
          </span>
          <a
            href="/api/openapi.json"
            className="inline-flex min-h-[44px] items-center font-semibold text-primary-strong underline-offset-2 hover:underline lg:min-h-0"
          >
            {s.apiSpecLink} ↗
          </a>
          <span className="text-text-muted">
            <DigitText
              text={interpolate(s.apiCount, {
                count: publicEntries.length + partnerEntries.length,
              })}
            />
          </span>
        </div>

        <div className="mt-4 rounded-2xl border border-border bg-card px-4 py-4">
          <h3 className="font-semibold text-text-main">{s.apiAuthTitle}</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-7 text-text-muted">
            <li>{s.apiAuthPublic}</li>
            <li>{s.apiAuthPartner}</li>
            <li>{s.apiAuthAdmin}</li>
          </ul>
          <p className="mt-2 text-sm text-text-subtle">{s.apiSummaryNote}</p>
        </div>

        <h3 className="mt-8 font-display text-lg font-bold text-text-main">{s.apiPublicGroup}</h3>
        <EndpointGroups groups={groupEntries(publicEntries)} locale={locale} countLabel={s.apiCount} />

        {partnerEntries.length > 0 ? (
          <>
            <h3 className="mt-8 font-display text-lg font-bold text-text-main">
              {s.apiPartnerGroup}
            </h3>
            <EndpointGroups
              groups={groupEntries(partnerEntries)}
              locale={locale}
              countLabel={s.apiCount}
            />
          </>
        ) : null}
      </section>
    </main>
  );
}
