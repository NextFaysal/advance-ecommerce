/**
 * /stores — store locator (ADV-19, doc 22). Renders the locations the
 * merchant recorded in Settings: pickup points (stores.pickup_points,
 * the same document checkout offers for click & collect) plus retail
 * locations (stores.retail_locations, display-only). Name / address /
 * hours are shown exactly as recorded; the map link is a Google Maps
 * search URL built from the recorded address text (no API key, no
 * coordinates are invented). When neither document is configured the
 * page says so plainly instead of showing placeholder stores.
 * Location names / addresses / hours are merchant data and render
 * exactly as recorded in BOTH locales; the page's own chrome copy
 * (heading, badges, empty state…) follows the URL locale via the
 * STRINGS table below (SEO wave 2 follow-up, 2026-12-06 — the body
 * used to be Bangla-only under /en too).
 */
import type { Metadata } from "next";
import { Icon } from "@/components/ui/icon";
import { loadPickupPoints, loadRetailLocations, type PickupPoint } from "@/checkout/pickup-points";
import { FALLBACK_LOCALE, normalizeLocale, pick, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { buildStoreItemListJsonLd, serializeJsonLd } from "@/seo/json-ld";

/** Page chrome copy per locale (bn is the source text this page has
 *  always carried; en added 2026-12-06). Merchant-recorded fields
 *  are NOT here — they render verbatim in both locales. */
const STRINGS = {
  bn: {
    metaTitle: "আমাদের স্টোর",
    metaDescription: "আমাদের পিকআপ পয়েন্ট ও স্টোরের ঠিকানা এবং খোলার সময়।",
    heading: "আমাদের স্টোর ও পিকআপ পয়েন্ট",
    intro:
      "অনলাইনে অর্ডার করে পিকআপ পয়েন্ট থেকে নিজে সংগ্রহ করতে পারবেন — চেকআউটে পিকআপ বেছে নিলেই পয়েন্টগুলো দেখানো হবে। স্টোরে এসে সরাসরি কেনাকাটাও করতে পারবেন।",
    pickupBadge: "পিকআপ পয়েন্ট",
    storeBadge: "স্টোর",
    openLabel: "খোলা",
    viewOnMap: "ম্যাপে দেখুন",
    emptyAria: "কোনো স্টোর নেই",
    emptyTitle: "এখনো কোনো স্টোরের তথ্য যোগ করা হয়নি",
    emptyBody:
      "আমাদের স্টোর ও পিকআপ পয়েন্টের তালিকা শীঘ্রই এখানে আসছে। ততদিন হোম ডেলিভারিতেই অর্ডার করুন — অথবা যোগাযোগের পেজ থেকে আমাদের সঙ্গে কথা বলুন।",
    contactCta: "যোগাযোগ করুন",
  },
  en: {
    metaTitle: "Our Stores",
    metaDescription: "Addresses and opening hours of our pickup points and stores.",
    heading: "Our Stores & Pickup Points",
    intro:
      "Order online and collect your order from a pickup point yourself — choose pickup at checkout and the points will be shown. You can also visit a store and shop in person.",
    pickupBadge: "Pickup Point",
    storeBadge: "Store",
    openLabel: "Open",
    viewOnMap: "View on map",
    emptyAria: "No stores",
    emptyTitle: "No store information added yet",
    emptyBody:
      "The list of our stores and pickup points is coming here soon. Until then, order with home delivery — or talk to us from the contact page.",
    contactCta: "Contact us",
  },
} satisfies Record<Locale, Record<string, string>>;

type StoresStrings = (typeof STRINGS)["bn"];

// Wave 52 (ISR conversion): this page reads only merchant Settings
// documents (stores.pickup_points / stores.retail_locations) — no
// cookies, no searchParams, no per-visitor state — so it no longer
// needs per-request rendering. ISR with a 300s window: Settings edits
// appear within five minutes, and the edge serves the page in the
// meantime (same window as /shop and /blog).
export const revalidate = 300;

// SEO wave 2: metadata is generated per URL locale so the page can
// declare its prefixed canonical + hreflang cluster; the title /
// description copy now follows the locale too (STRINGS above).
export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
  const s = pick(locale, STRINGS);
  return {
    title: s.metaTitle,
    description: s.metaDescription,
    alternates: localeAlternates(locale, "/stores"),
  };
}

function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

function LocationCard({
  point,
  pickup,
  s,
}: {
  point: PickupPoint;
  pickup: boolean;
  s: StoresStrings;
}) {
  return (
    <article className="flex flex-col rounded-3xl border border-border bg-card p-6 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-lg font-semibold text-text-main">{point.name}</h2>
        {pickup ? (
          <span className="shrink-0 rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
            {s.pickupBadge}
          </span>
        ) : (
          <span className="shrink-0 rounded-full bg-surface-2 px-3 py-1 text-xs font-semibold text-text-muted">
            {s.storeBadge}
          </span>
        )}
      </div>
      <p className="mt-3 flex items-start gap-2 text-sm leading-6 text-text-muted">
        <span aria-hidden="true" className="mt-0.5 shrink-0 text-brand-600">
          <Icon name="store" size={16} />
        </span>
        <span>{point.address}</span>
      </p>
      {point.hours ? (
        <p className="mt-2 flex items-start gap-2 text-sm leading-6 text-text-muted">
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-brand-600">
            <Icon name="clock" size={16} />
          </span>
          <span>
            {s.openLabel}: {point.hours}
          </span>
        </p>
      ) : null}
      <a
        href={mapsUrl(point.address)}
        target="_blank"
        rel="noopener noreferrer"
        className="focus-ring mt-4 inline-flex min-h-[44px] w-fit items-center gap-1.5 rounded-md border border-border px-4 text-sm font-medium text-text-main transition motion-fast hover:border-brand-300"
      >
        {s.viewOnMap} <Icon name="arrow-right" size={14} />
      </a>
    </article>
  );
}

export default async function StoresPage({ params }: { params: { locale: string } }) {
  const locale = normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
  const s = pick(locale, STRINGS);
  const [pickupPoints, retailLocations] = await Promise.all([
    loadPickupPoints(),
    loadRetailLocations(),
  ]);
  const total = pickupPoints.length + retailLocations.length;

  // SEO wave (2026-12-06): Store ItemList structured data from the
  // same locations this page renders (recorded name/address/hours
  // only — nothing invented), emitted only when locations exist.
  const storesJsonLd =
    total > 0
      ? {
          "@context": "https://schema.org",
          ...buildStoreItemListJsonLd(
            [...pickupPoints, ...retailLocations].map((p) => ({
              name: p.name,
              address: p.address,
              hours: p.hours ?? null,
            })),
          ),
        }
      : null;

  return (
    <main className="mx-auto w-full max-w-[1100px] px-4 pb-24 pt-6 sm:px-6">
      {storesJsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(storesJsonLd) }}
        />
      ) : null}
      <h1 className="font-display text-h1">{s.heading}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-text-muted">{s.intro}</p>

      {total === 0 ? (
        <section className="mt-8 rounded-2xl border border-border bg-card px-6 py-14 text-center shadow-card" aria-label={s.emptyAria}>
          <span aria-hidden="true" className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-brand-50 text-brand-500">
            <Icon name="store" size={28} />
          </span>
          <h2 className="mt-4 text-h3">{s.emptyTitle}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-text-muted">
            {s.emptyBody}
          </p>
          <a
            href="/contact"
            className="brand-gradient focus-ring mt-5 inline-flex min-h-[44px] items-center rounded-md px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
          >
            {s.contactCta}
          </a>
        </section>
      ) : (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {pickupPoints.map((p) => (
            <LocationCard key={`pickup-${p.id}`} point={p} pickup s={s} />
          ))}
          {retailLocations.map((p) => (
            <LocationCard key={`retail-${p.id}`} point={p} pickup={false} s={s} />
          ))}
        </div>
      )}
    </main>
  );
}
