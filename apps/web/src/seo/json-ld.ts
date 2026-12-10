/**
 * Shared JSON-LD helpers (SEO wave, 2026-12-06).
 *
 * One place builds every structured-data block the storefront emits,
 * and one serializer renders it safely into a
 * <script type="application/ld+json"> tag: a raw "</script>" (or any
 * "<") inside a merchant-entered string would otherwise break out of
 * the script element, so "<" is escaped as the six-character JSON
 * string escape for U+003C — JSON parsers read that back as the
 * literal character, so the data is unchanged.
 *
 * Builders are pure: callers pass already-resolved display values
 * (store name, prices in taka, canonical URLs). Money arrives as
 * poisha and is converted here with the same display-only rule the
 * PDP always used (fromPoisha → 2dp string).
 */
import { fromPoisha } from "@advance-ecommerce/validators";
import { intlLocale, type Locale } from "@/i18n/locale";

/** Serialize a JSON-LD payload for inline <script> injection. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** Absolute site origin from NEXT_PUBLIC_APP_URL (no trailing slash);
 *  "" when the env is unset — callers then emit relative-free blocks
 *  without a url rather than inventing a host. */
export function siteBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL ?? "";
  return raw.replace(/\/$/, "");
}

export interface OrganizationInput {
  name: string;
  url?: string;
  logo?: string;
  phone?: string;
  email?: string;
  /** Free-text store address (general.store_address). */
  address?: string;
  /** Public social profile URLs (social.*) → sameAs. Empty entries
   *  are dropped; no sameAs key is emitted when none remain. */
  sameAs?: string[];
  /** Trade licence number (general.trade_licence) → identifier.
   *  The non-public BIN is never emitted here. */
  tradeLicence?: string;
}

export function buildOrganizationJsonLd(input: OrganizationInput): Record<string, unknown> {
  const sameAs = [...new Set((input.sameAs ?? []).map((url) => url.trim()).filter(Boolean))];
  return {
    "@type": "Organization",
    name: input.name,
    ...(input.url ? { url: input.url } : {}),
    ...(input.logo ? { logo: input.logo } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
    ...(input.phone ? { telephone: input.phone } : {}),
    ...(input.email ? { email: input.email } : {}),
    ...(input.address
      ? { address: { "@type": "PostalAddress", streetAddress: input.address } }
      : {}),
    ...(input.tradeLicence
      ? {
          identifier: {
            "@type": "PropertyValue",
            name: "Trade Licence",
            value: input.tradeLicence,
          },
        }
      : {}),
    ...(input.phone || input.email
      ? {
          contactPoint: {
            "@type": "ContactPoint",
            contactType: "customer service",
            ...(input.phone ? { telephone: input.phone } : {}),
            ...(input.email ? { email: input.email } : {}),
          },
        }
      : {}),
  };
}

export function buildWebSiteJsonLd(input: { name: string; url: string }): Record<string, unknown> {
  return {
    "@type": "WebSite",
    name: input.name,
    url: input.url,
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${input.url}/search?q={query}`,
      },
      "query-input": "required name=query",
    },
  };
}

/** Home-page graph: the store itself + its website/search entry. */
export function buildHomeJsonLd(input: OrganizationInput & { url: string }): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@graph": [buildOrganizationJsonLd(input), buildWebSiteJsonLd({ name: input.name, url: input.url })],
  };
}

export interface ProductJsonLdInput {
  name: string;
  description: string;
  imageUrls: string[];
  sku?: string;
  /** First variant barcode, emitted as gtin only when it is a valid
   *  GTIN length (8/12/13/14 digits) — anything else is not a GTIN. */
  gtin?: string | null;
  brandName?: string | null;
  categoryName?: string | null;
  ratingAverage: number | null;
  reviewCount: number;
  /** Canonical PDP URL (absolute when the app URL is configured). */
  url?: string;
  /** Price-on-request products publish NO offers block (unchanged
   *  rule from the PDP: a structured price would defeat the hiding). */
  priceOnRequest: boolean;
  minPricePoisha: number;
  maxPricePoisha: number;
  /** Distinct purchasable variant count for AggregateOffer.offerCount. */
  offerCount: number;
  inStock: boolean;
  /** URL locale of the rendering page (SEO wave 2): emitted as
   *  inLanguage so the document describes the language version it
   *  was built for. The caller builds `url` as the prefixed
   *  canonical. Omit for the pre-prefix behaviour. */
  locale?: Locale;
}

export function buildProductJsonLd(input: ProductJsonLdInput): Record<string, unknown> {
  let offers: Record<string, unknown> | undefined;
  if (!input.priceOnRequest) {
    const availability = input.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock";
    if (input.maxPricePoisha > input.minPricePoisha) {
      offers = {
        "@type": "AggregateOffer",
        priceCurrency: "BDT",
        lowPrice: fromPoisha(input.minPricePoisha).toFixed(2),
        highPrice: fromPoisha(input.maxPricePoisha).toFixed(2),
        offerCount: input.offerCount,
        availability,
        itemCondition: "https://schema.org/NewCondition",
        ...(input.url ? { url: input.url } : {}),
      };
    } else {
      offers = {
        "@type": "Offer",
        priceCurrency: "BDT",
        price: fromPoisha(input.minPricePoisha).toFixed(2),
        availability,
        itemCondition: "https://schema.org/NewCondition",
        ...(input.url ? { url: input.url } : {}),
      };
    }
  }
  const gtin = input.gtin && /^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(input.gtin.trim()) ? input.gtin.trim() : null;
  return {
    "@type": "Product",
    name: input.name,
    description: input.description,
    ...(input.locale ? { inLanguage: intlLocale(input.locale) } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.imageUrls.length > 0 ? { image: input.imageUrls } : {}),
    ...(input.sku ? { sku: input.sku } : {}),
    ...(gtin ? { gtin } : {}),
    ...(input.categoryName ? { category: input.categoryName } : {}),
    ...(input.reviewCount > 0 && input.ratingAverage !== null
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: input.ratingAverage,
            reviewCount: input.reviewCount,
          },
        }
      : {}),
    ...(input.brandName ? { brand: { "@type": "Brand", name: input.brandName } } : {}),
    ...(offers ? { offers } : {}),
  };
}

export function buildBreadcrumbJsonLd(
  items: Array<{ name: string; url: string }>,
): Record<string, unknown> {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function buildFaqPageJsonLd(
  items: Array<{ question: string; answer: string }>,
): Record<string, unknown> {
  return {
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

export function buildBlogPostingJsonLd(input: {
  headline: string;
  description?: string;
  datePublished: string;
  authorName: string;
  image?: string | null;
  url?: string;
  /** URL locale of the rendering page (SEO wave 2) → inLanguage;
   *  the caller builds `url` as the prefixed canonical. */
  locale?: Locale;
}): Record<string, unknown> {
  return {
    "@type": "BlogPosting",
    headline: input.headline,
    ...(input.locale ? { inLanguage: intlLocale(input.locale) } : {}),
    ...(input.description ? { description: input.description } : {}),
    datePublished: input.datePublished,
    author: { "@type": "Organization", name: input.authorName },
    ...(input.image ? { image: input.image } : {}),
    ...(input.url ? { url: input.url, mainEntityOfPage: input.url } : {}),
  };
}

export interface StoreLocationJsonLdInput {
  name: string;
  address: string;
  /** Free-text hours as the merchant recorded them ("সকাল ৯টা – রাত ৯টা");
   *  schema.org openingHours wants a machine format, so the recorded
   *  text is carried verbatim only when present — never parsed/invented. */
  hours?: string | null;
}

export function buildStoreItemListJsonLd(
  locations: StoreLocationJsonLdInput[],
): Record<string, unknown> {
  return {
    "@type": "ItemList",
    itemListElement: locations.map((loc, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: {
        "@type": "Store",
        name: loc.name,
        address: loc.address,
        ...(loc.hours ? { openingHours: loc.hours } : {}),
      },
    })),
  };
}

/** ItemList for a category landing's product grid (name + URL each). */
export function buildItemListJsonLd(
  items: Array<{ name: string; url: string }>,
): Record<string, unknown> {
  return {
    "@type": "ItemList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}
