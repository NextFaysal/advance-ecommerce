/**
 * Store-level SEO defaults (SEO wave, 2026-12-06).
 *
 * One resolver for the values the root layout, the home page and the
 * JSON-LD builders share: the store's own name/logo/contact details
 * (Admin → Settings, general.* keys) plus the dedicated seo.* keys
 * (default meta descriptions, default OG image, Google Search
 * Console verification). Every read goes through getSetting's memo,
 * and every failure degrades to the same honest fallbacks the
 * storefront already used — an unset store name never becomes the
 * platform's name in a title tag.
 */
import { getSetting } from "@/lib/settings";
import { getStoreDefaultLocale } from "@/i18n/server";
import type { Locale } from "@/i18n/locale";
import { siteBaseUrl } from "./json-ld";

export const SEO_SETTING_KEYS = {
  defaultDescriptionBn: "seo.default_description_bn",
  defaultDescriptionEn: "seo.default_description_en",
  defaultOgImage: "seo.default_og_image",
  gscVerification: "seo.gsc_verification",
} as const;

export interface StoreSeoDefaults {
  storeName: string;
  locale: Locale;
  /** Default meta description in the store default locale ("" when
   *  the merchant has not written one — callers fall back). */
  defaultDescription: string;
  defaultOgImage: string;
  logoUrl: string;
  supportPhone: string;
  supportEmail: string;
  gscVerification: string;
  /** Absolute origin from NEXT_PUBLIC_APP_URL, "" when unset. */
  baseUrl: string;
}

async function read(key: string): Promise<string> {
  try {
    return (await getSetting(key))?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function getStoreSeoDefaults(localeOverride?: Locale): Promise<StoreSeoDefaults> {
  // SEO wave 2: locale-prefixed pages pass their URL locale so the
  // resolved defaults (locale field, default description) describe
  // the version being rendered, not the store default. No argument
  // keeps the original store-default behaviour for unprefixed
  // surfaces (root layout, feeds, admin).
  const locale = localeOverride ?? (await getStoreDefaultLocale());
  const [storeName, descBn, descEn, ogImage, logoUrl, phone, email, gsc] = await Promise.all([
    read("general.store_name"),
    read(SEO_SETTING_KEYS.defaultDescriptionBn),
    read(SEO_SETTING_KEYS.defaultDescriptionEn),
    read(SEO_SETTING_KEYS.defaultOgImage),
    read("branding.logo_url"),
    read("general.support_phone"),
    read("general.support_email"),
    read(SEO_SETTING_KEYS.gscVerification),
  ]);
  return {
    storeName,
    locale,
    defaultDescription: locale === "en" ? descEn || descBn : descBn || descEn,
    defaultOgImage: ogImage,
    logoUrl,
    supportPhone: phone,
    supportEmail: email,
    gscVerification: gsc,
    baseUrl: siteBaseUrl(),
  };
}

/** Truncate a long plain-text description to ~maxChars at a word
 *  boundary for use as a meta description fallback. */
export function truncateMetaDescription(text: string, maxChars = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + "…";
}

/** Fallback meta description when the merchant has written none:
 *  derived from the store name only — never platform copy. */
export function fallbackDescription(storeName: string, locale: Locale): string {
  if (storeName) {
    return locale === "en"
      ? `${storeName} — online shopping with home delivery and cash on delivery across Bangladesh.`
      : `${storeName} — সারাদেশে হোম ডেলিভারি ও ক্যাশ অন ডেলিভারিসহ অনলাইন কেনাকাটা।`;
  }
  return locale === "en"
    ? "Online shopping with home delivery and cash on delivery across Bangladesh."
    : "সারাদেশে হোম ডেলিভারি ও ক্যাশ অন ডেলিভারিসহ অনলাইন কেনাকাটা।";
}
