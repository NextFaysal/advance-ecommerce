/**
 * /developers — design & development credit page (owner request
 * 2027-01-01; creative redesign wave M3 same day). The footer
 * bottom bar links here ("Design & Development: Faysal Molla",
 * Developer-only hideable via `general.show_developer_credit`).
 *
 * Design idea (M3): an editorial-terminal page — oversized name
 * typography annotated like code (mono kickers, `//` section
 * markers, a live terminal card showing real API calls), because
 * the subject is a developer and the second half is an API
 * console. Theme tokens only (primary/nav/card/border/text-*),
 * so every theme + dark/light inherits it; dot-grid backdrop is
 * CSS radial-gradient in currentColor-free token colour; motion
 * is ds-rise (transform/opacity, reduced-motion handled in
 * globals.css). No external images or fonts.
 *
 * Two halves:
 *  1. Developer profile — Faysal Molla, Founder at Qosprey
 *     (facts from https://faysalmolla.me/, verified 2027-01-01).
 *  2. API documentation — server-rendered from API_ROUTE_REGISTRY
 *     (src/platform/openapi.ts), same source as /api/openapi.json.
 *     Public + partner only; admin operations NOT enumerated;
 *     includeInSpec:false excluded as in the published spec.
 *     Search/filter + copy live in ./api-console (client).
 *
 * Locale chrome via STRINGS (stores/brands pattern); endpoint
 * summaries are developer-facing English, verbatim both locales.
 * ISR + force-static like the other store landings.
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
import { ApiConsole, CopyButton, type ConsoleSection } from "./api-console";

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
    apiJumpCta: "API ডকুমেন্টেশন",
    statShipped: "শিপ করা প্রোডাক্ট ও ওয়েবসাইট",
    statWeb: "থেকে ওয়েব ডেভেলপমেন্ট",
    statAi: "থেকে AI নিয়ে কাজ",
    statBase: "খুলনা → বিশ্বজুড়ে",
    terminalTitle: "এই স্টোরের API — লাইভ উদাহরণ",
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
    timelineTitle: "যাত্রা",
    timeline2022: "ওয়েব ডিজাইন ও ডেভেলপমেন্ট শুরু",
    timeline2023: "Qosprey প্রতিষ্ঠা — নিজের প্রোডাক্ট ও ক্লায়েন্ট কাজ",
    timeline2025: "AI এজেন্ট ও অটোমেশন সিস্টেমে কাজ শুরু",
    timelineNow: "বাংলাদেশ-প্রথম ই-কমার্স প্ল্যাটফর্মসহ ১৩টি প্রোডাক্ট শিপ",
    timelineNowYear: "এখন",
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
    apiSearchPlaceholder: "Endpoint খুঁজুন — যেমন products, orders, GET…",
    apiNoResults: "কোনো endpoint মেলেনি:",

    buildTitle: "তিনি যা বানান",
    buildAgents: "AI এজেন্ট — গবেষণা, সাপোর্ট ও অপারেশনের জন্য",
    buildAgentsBody: "এজেন্ট প্রথম ধাপের কাজ করে, মানুষ অনুমোদন দেয় — তারপরই কিছু কাস্টমারের কাছে যায়। এই স্টোরের পেছনেও একই পদ্ধতি।",
    buildSprint: "Qosprey Agent Sprint",
    buildSprintBody: "একটা workflow ১৪ দিনে অটোমেট করা হয় — আগে ফ্রি অডিট, তারপর সিদ্ধান্ত।",
    buildWeb: "ওয়েব প্রোডাক্ট ও ই-কমার্স সিস্টেম",
    buildWebBody: "MERN/Next.js দিয়ে পূর্ণাঙ্গ প্রোডাক্ট — স্টোরফ্রন্ট, অ্যাডমিন, পেমেন্ট, কুরিয়ার, APIসহ, যেমন এই স্টোরটা।",
    quoteText: "An agent is only useful when it is wired into the tools, data and approval habits a team already has.",
    quoteBy: "— Faysal Molla",
    workTitle: "নির্বাচিত কাজ",
    workYdsb: "YDSB — বহুভাষিক প্ল্যাটফর্ম",
    workLalSabuj: "Lal Sabuj Society — ওয়েবসাইট ও ডিজিটাল উপস্থিতি",
    workBloodflow: "BloodFlow — রক্তদান প্ল্যাটফর্ম",
    workLikeLive: "LikeLive — রিয়েল-টাইম ভিডিও কলিং (LiveKit + AI ট্রান্সক্রিপশন)",
    workGhurte: "Ghurte Jabo — ভ্রমণ প্ল্যাটফর্ম",
    workServercraft: "ServerCraft Lab (faysal.cloud) — হোস্টিং প্রকাশনা, owner/editor",
    eduTitle: "শিক্ষা",
    eduBody: "BA (Hons) English Literature, Daulatpur College (National University)। MA in English চলমান।",
    langTitle: "ভাষা",
    langBody: "বাংলা · English",
    linksTitle: "লিংক",
    timeline2019: "Kalia Upazila Blood Foundation-এ কমিউনিটি ভলান্টিয়ার",
    timeline2022b: "ওয়েব ডিজাইন শুরু; এপ্রিল ২০২২ থেকে Lal Sabuj Society-তে part-time",
    timeline2023b: "Qosprey প্রতিষ্ঠা (জানুয়ারি); GitHub-এ NextFaysal (মে, ১৪টি public repo)",
    copy: "কপি",
    copied: "কপি হয়েছে ✓",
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
    apiJumpCta: "API documentation",
    statShipped: "products & websites shipped",
    statWeb: "building for the web since",
    statAi: "working with AI since",
    statBase: "Khulna → worldwide",
    terminalTitle: "This store's API — live examples",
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
    timelineTitle: "The journey",
    timeline2022: "Started in web design & development",
    timeline2023: "Founded Qosprey — own products and client work",
    timeline2025: "Began building AI agents & automation systems",
    timelineNow: "13 products shipped, including this Bangladesh-first commerce platform",
    timelineNowYear: "Now",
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
    apiSearchPlaceholder: "Search endpoints — e.g. products, orders, GET…",
    apiNoResults: "No endpoint matches",

    buildTitle: "What he builds",
    buildAgents: "AI agents — for research, support & operations",
    buildAgentsBody: "The agent does the first pass; a human approves before anything reaches a customer. The same method runs behind this store.",
    buildSprint: "Qosprey Agent Sprint",
    buildSprintBody: "One workflow automated in 14 days — free audit first, then you decide.",
    buildWeb: "Web products & commerce systems",
    buildWebBody: "Complete products on MERN/Next.js — storefront, admin, payments, courier and API, like this store.",
    quoteText: "An agent is only useful when it is wired into the tools, data and approval habits a team already has.",
    quoteBy: "— Faysal Molla",
    workTitle: "Selected work",
    workYdsb: "YDSB — multilingual platform",
    workLalSabuj: "Lal Sabuj Society — website & digital presence",
    workBloodflow: "BloodFlow — blood-donation platform",
    workLikeLive: "LikeLive — real-time video calling (LiveKit + AI transcription)",
    workGhurte: "Ghurte Jabo — travel platform",
    workServercraft: "ServerCraft Lab (faysal.cloud) — hosting publication, owner/editor",
    eduTitle: "Education",
    eduBody: "BA (Hons) in English Literature, Daulatpur College (National University). MA in English in progress.",
    langTitle: "Languages",
    langBody: "বাংলা · English",
    linksTitle: "Links",
    timeline2019: "Community volunteer, Kalia Upazila Blood Foundation",
    timeline2022b: "Started web design; part-time at Lal Sabuj Society from April 2022",
    timeline2023b: "Founded Qosprey (January); GitHub NextFaysal from May, 14 public repos",
    copy: "Copy",
    copied: "Copied ✓",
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
  return parts[3] ?? parts[2] ?? "api";
}

function toConsoleGroups(entries: ApiRouteEntry[]): ConsoleSection["groups"] {
  const groups = new Map<string, ApiRouteEntry[]>();
  for (const entry of entries) {
    const key = groupKey(entry);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({
      key,
      items: items.map((e) => ({
        method: e.method,
        path: e.path,
        summary: e.summary.replace(/<redacted>/g, "API"),
      })),
    }));
}

/** Dot-grid backdrop, token-coloured, masked to fade out. */
const DOT_GRID = {
  backgroundImage:
    "radial-gradient(circle, rgb(var(--c-text-main) / 0.14) 1px, transparent 1px)",
  backgroundSize: "22px 22px",
  maskImage: "linear-gradient(to bottom, black 55%, transparent 100%)",
  WebkitMaskImage: "linear-gradient(to bottom, black 55%, transparent 100%)",
} as const;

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
  const totalEndpoints = publicEntries.length + partnerEntries.length;

  const sections: ConsoleSection[] = [
    { id: "public", title: s.apiPublicGroup, groups: toConsoleGroups(publicEntries) },
    ...(partnerEntries.length > 0
      ? [{ id: "partner", title: s.apiPartnerGroup, groups: toConsoleGroups(partnerEntries) }]
      : []),
  ];

  const personJsonLd = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: DEVELOPER_NAME,
    jobTitle: "Founder, Qosprey — Full-stack JavaScript & AI developer",
    url: DEVELOPER_WEBSITE,
    address: { "@type": "PostalAddress", addressLocality: "Khulna", addressCountry: "BD" },
    worksFor: { "@type": "Organization", name: "Qosprey", foundingDate: "2023-01" },
  };

  const stats = [
    { value: "13", label: s.statShipped },
    { value: "2022", label: s.statWeb },
    { value: "2025", label: s.statAi },
    { value: "BD→World", label: s.statBase },
  ];
  const stack = ["Next.js", "TypeScript", "MERN", "PostgreSQL", "AI Agents", "bKash / Nagad"];
  const timeline = [
    { year: "2019", text: s.timeline2019 },
    { year: "2022", text: s.timeline2022b },
    { year: "2023", text: s.timeline2023b },
    { year: "2025", text: s.timeline2025 },
    { year: s.timelineNowYear, text: s.timelineNow },
  ];
  const builds = [
    { title: s.buildAgents, body: s.buildAgentsBody },
    { title: s.buildSprint, body: s.buildSprintBody },
    { title: s.buildWeb, body: s.buildWebBody },
  ];
  const works = [s.workYdsb, s.workLalSabuj, s.workBloodflow, s.workLikeLive, s.workGhurte, s.workServercraft];
  const links = [
    { label: "faysalmolla.me", href: "https://faysalmolla.me/" },
    { label: "qosprey.com", href: "https://qosprey.com" },
    { label: "github.com/NextFaysal", href: "https://github.com/NextFaysal" },
    { label: "linkedin.com/in/faysal-molla-qosprey", href: "https://www.linkedin.com/in/faysal-molla-qosprey" },
    { label: "faysal.cloud", href: "https://faysal.cloud" },
  ];
  const facts = [
    { label: s.factLocation, value: s.factLocationValue },
    { label: s.factCompany, value: s.factCompanyValue },
    { label: s.factStack, value: s.factStackValue },
    { label: s.factShipped, value: s.factShippedValue },
  ];

  return (
    <main className="mx-auto min-w-0 max-w-[1200px] px-4 py-6 sm:px-6 lg:py-10">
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

      {/* ── Hero: editorial terminal ─────────────────────────────── */}
      <section className="relative mt-2 overflow-hidden rounded-[2rem] border border-border bg-card">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={DOT_GRID} />
        {/* primary edge accent — solid token colour, no gradient */}
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1.5 bg-primary" />
        <div className="relative px-5 pb-8 pt-10 sm:px-10 sm:pt-14">
          <p className="anim-rise font-mono text-xs font-bold uppercase tracking-[0.22em] text-primary-strong">
            <span aria-hidden="true">{"// "}</span>
            {s.heroKicker}
          </p>
          <h1 className="anim-rise mt-3 font-display text-[clamp(2.75rem,11vw,6rem)] font-bold leading-[0.95] tracking-tight text-text-main">
            Faysal
            <br />
            Molla<span className="text-primary">.</span>
          </h1>
          <p className="anim-rise mt-4 font-mono text-sm font-semibold text-text-muted sm:text-base">
            {s.heroRole}
          </p>
          <p className="mt-4 max-w-2xl text-base leading-7 text-text-muted sm:text-lg sm:leading-8">
            {s.heroIntro}
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <a
              href={DEVELOPER_WEBSITE}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground shadow-glow transition-transform duration-base hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {s.websiteCta}
              <span className="font-mono font-semibold">faysalmolla.me ↗</span>
            </a>
            <a
              href="#api"
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-border-strong bg-card px-5 font-mono text-sm font-bold text-text-main transition-colors duration-fast hover:border-primary hover:text-primary-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true">{"</>"}</span> {s.apiJumpCta}
            </a>
          </div>

          {/* Stats strip */}
          <dl className="mt-10 grid grid-cols-2 gap-x-4 gap-y-6 border-t border-border pt-7 lg:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label}>
                <dd className="font-display text-3xl font-bold tabular-nums text-text-main sm:text-4xl">
                  <DigitText text={stat.value} />
                </dd>
                <dt className="mt-1 text-sm leading-5 text-text-muted">{stat.label}</dt>
              </div>
            ))}
          </dl>
        </div>

        {/* Terminal: real endpoints from this store */}
        <div className="relative border-t border-border bg-nav text-nav-foreground">
          <div className="flex items-center gap-2 px-5 pt-4 sm:px-10" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-primary" />
            <span className="h-2.5 w-2.5 rounded-full bg-nav-foreground/40" />
            <span className="h-2.5 w-2.5 rounded-full bg-nav-foreground/40" />
            <span className="ml-2 font-mono text-xs opacity-70">{s.terminalTitle}</span>
          </div>
          <pre className="overflow-x-auto px-5 pb-6 pt-3 font-mono text-[13px] leading-6 sm:px-10 sm:text-sm">
            <code>
              <span className="opacity-60">$</span> curl {baseUrl}/api/v1/public/products{"\n"}
              <span className="opacity-60">→</span> 200 OK ·{" "}
              <DigitText text={interpolate(s.apiCount, { count: totalEndpoints })} />{"\n"}
              <span className="opacity-60">$</span> curl {baseUrl}/api/openapi.json{"\n"}
              <span className="opacity-60">→</span> OpenAPI 3 · public + partner
            </code>
          </pre>
        </div>
      </section>

      {/* ── About / timeline / facts ─────────────────────────────── */}
      <section className="mt-12 grid gap-10 lg:grid-cols-[1.5fr_1fr] lg:gap-14">
        <div>
          <h2 className="font-display text-2xl font-bold text-text-main sm:text-3xl">
            <span className="mr-2 font-mono text-lg font-semibold text-primary-strong" aria-hidden="true">
              {"//"}
            </span>
            {s.aboutTitle}
          </h2>
          <p className="mt-4 max-w-2xl text-base leading-8 text-text-muted">{s.aboutBody}</p>

          <ul className="mt-6 flex flex-wrap gap-2" aria-label={s.factStack}>
            {stack.map((item) => (
              <li
                key={item}
                className="rounded-full border border-border bg-card px-3.5 py-1.5 font-mono text-xs font-semibold text-text-main"
              >
                {item}
              </li>
            ))}
          </ul>

          <h3 className="mt-10 font-display text-lg font-bold text-text-main">{s.timelineTitle}</h3>
          <ol className="mt-4 border-l-2 border-border pl-0">
            {timeline.map((item) => (
              <li key={item.year} className="relative pb-6 pl-8 last:pb-0">
                <span
                  aria-hidden="true"
                  className="absolute -left-[7px] top-1.5 h-3 w-3 rounded-full border-2 border-card bg-primary"
                />
                <span className="font-mono text-sm font-bold text-primary-strong">
                  <DigitText text={item.year} />
                </span>
                <p className="mt-0.5 leading-6 text-text-muted">{item.text}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className="space-y-6">
          <dl className="rounded-3xl border border-border bg-card px-6 py-2">
            {facts.map((fact) => (
              <div
                key={fact.label}
                className="border-b border-border py-4 last:border-0"
              >
                <dt className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-text-subtle">
                  {fact.label}
                </dt>
                <dd className="mt-1 font-medium leading-6 text-text-main">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <div className="rounded-3xl bg-nav px-6 py-6 text-nav-foreground">
            <h3 className="font-display text-lg font-bold">{s.creditTitle}</h3>
            <p className="mt-2 leading-7 opacity-90">{s.creditBody}</p>
            <a
              href={DEVELOPER_WEBSITE}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 font-mono text-sm font-bold underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nav-foreground"
            >
              faysalmolla.me ↗
            </a>
          </div>
        </div>
      </section>


      {/* ── What he builds / quote / selected work ─────────────── */}
      <section className="mt-14">
        <h2 className="font-display text-2xl font-bold text-text-main sm:text-3xl">
          <span className="mr-2 font-mono text-lg font-semibold text-primary-strong" aria-hidden="true">{"//"}</span>
          {s.buildTitle}
        </h2>
        <div className="mt-6 grid gap-px overflow-hidden rounded-3xl border border-border bg-border md:grid-cols-3">
          {builds.map((b, i) => (
            <div key={b.title} className="bg-card px-6 py-6">
              <p className="font-mono text-sm font-bold text-primary-strong">0{i + 1}</p>
              <h3 className="mt-2 font-display text-lg font-bold leading-6 text-text-main">{b.title}</h3>
              <p className="mt-2 leading-7 text-text-muted">{b.body}</p>
            </div>
          ))}
        </div>
        <figure className="mt-8 border-l-4 border-primary bg-card px-6 py-6 sm:px-8">
          <blockquote className="font-display text-xl font-semibold leading-8 text-text-main sm:text-2xl sm:leading-9">
            “{s.quoteText}”
          </blockquote>
          <figcaption className="mt-3 font-mono text-sm font-semibold text-text-muted">{s.quoteBy}</figcaption>
        </figure>

        <div className="mt-12 grid gap-10 lg:grid-cols-[1.5fr_1fr] lg:gap-14">
          <div>
            <h3 className="font-display text-xl font-bold text-text-main">{s.workTitle}</h3>
            <ul className="mt-4 divide-y divide-border border-y border-border">
              {works.map((w) => (
                <li key={w} className="flex items-baseline gap-3 py-3.5">
                  <span aria-hidden="true" className="font-mono text-sm font-bold text-primary-strong">→</span>
                  <span className="leading-6 text-text-main">{w}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-6">
            <div>
              <h3 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-text-subtle">{s.eduTitle}</h3>
              <p className="mt-2 leading-7 text-text-muted">{s.eduBody}</p>
            </div>
            <div>
              <h3 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-text-subtle">{s.langTitle}</h3>
              <p className="mt-2 leading-7 text-text-muted">{s.langBody}</p>
            </div>
            <div>
              <h3 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-text-subtle">{s.linksTitle}</h3>
              <ul className="mt-2 space-y-1">
                {links.map((l) => (
                  <li key={l.href}>
                    <a href={l.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center font-mono text-sm font-semibold text-primary-strong underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9">
                      {l.label} ↗
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ── API console ──────────────────────────────────────────── */}
      <section id="api" className="mt-16 scroll-mt-24">
        <h2 className="font-display text-2xl font-bold text-text-main sm:text-3xl">
          <span className="mr-2 font-mono text-lg font-semibold text-primary-strong" aria-hidden="true">
            {"//"}
          </span>
          {s.apiTitle}
        </h2>
        <p className="mt-3 max-w-3xl leading-7 text-text-muted">{s.apiIntro}</p>

        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-border bg-card px-4 py-3">
          <span className="min-w-0 text-sm text-text-muted">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-text-subtle">
              {s.apiBaseUrl}
            </span>
            <code className="mt-0.5 block break-all font-mono text-sm font-semibold text-text-main">
              {baseUrl}
            </code>
          </span>
          <CopyButton value={baseUrl} label={s.copy} copiedLabel={s.copied} className="ml-auto" />
          <a
            href="/api/openapi.json"
            className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 font-mono text-xs font-bold text-primary-foreground transition-transform duration-base hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9"
          >
            {s.apiSpecLink} ↗
          </a>
        </div>

        <div className="mt-4 grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3">
          {[
            { tag: "public", text: s.apiAuthPublic },
            { tag: "partner", text: s.apiAuthPartner },
            { tag: "admin", text: s.apiAuthAdmin },
          ].map((cell) => (
            <div key={cell.tag} className="bg-card px-5 py-4">
              <p className="font-mono text-xs font-bold uppercase tracking-wider text-primary-strong">
                {cell.tag}
              </p>
              <p className="mt-1.5 text-sm leading-6 text-text-muted">{cell.text}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-sm text-text-subtle">
          {s.apiAuthTitle} · {s.apiSummaryNote}
        </p>

        <div className="mt-8">
          <ApiConsole
            sections={sections}
            searchPlaceholder={s.apiSearchPlaceholder}
            noResults={s.apiNoResults}
            countLabel={s.apiCount}
            copyLabel={s.copy}
            copiedLabel={s.copied}
          />
        </div>
      </section>
    </main>
  );
}
