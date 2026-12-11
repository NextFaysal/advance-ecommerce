/**
 * Business identity — client-safe types (identity core slice).
 *
 * This module carries NO server imports (no settings store, no
 * Prisma), so client components (storefront shell, theme slots via
 * props) and server code share one shape. The server resolver that
 * fills it from the Settings store is
 * src/identity/business-identity.ts (getBusinessIdentity).
 *
 * Every field is a plain display string; "" means "not configured"
 * and consumers must hide the corresponding UI rather than invent a
 * value. No secret ever rides this shape. `storeBin` is the one
 * non-public field: it is admin/invoice data (general.store_bin,
 * isPublic=false) and must never be copied into a public payload —
 * the public settings route deliberately does not serve it.
 */

/** The store's public social profile URLs ("" = not configured). */
export interface SocialLinks {
  facebook: string;
  instagram: string;
  youtube: string;
  tiktok: string;
}

export const EMPTY_SOCIAL_LINKS: SocialLinks = {
  facebook: "",
  instagram: "",
  youtube: "",
  tiktok: "",
};

export interface BusinessIdentity {
  /** general.store_name */
  storeName: string;
  /** general.tagline — short public strapline (footer/header/SEO). */
  tagline: string;
  /** branding.logo_url */
  logoUrl: string;
  /** branding.favicon_url ("" = the built-in /favicon.svg). */
  faviconUrl: string;
  /** general.support_phone */
  supportPhone: string;
  /**
   * Effective WhatsApp number: general.whatsapp_number when set,
   * otherwise general.support_phone (the pre-existing behaviour —
   * the floating WhatsApp button used the support phone).
   */
  whatsappNumber: string;
  /** general.support_email */
  supportEmail: string;
  /** general.store_address */
  storeAddress: string;
  /**
   * general.store_bin — NON-PUBLIC (admin card + invoices only).
   * Never include in public settings / JSON-LD / theme props.
   */
  storeBin: string;
  /** general.trade_licence — public (footer / JSON-LD identifier). */
  tradeLicence: string;
  /** social.facebook_url / instagram_url / youtube_url / tiktok_url */
  socialLinks: SocialLinks;
}

export const EMPTY_BUSINESS_IDENTITY: BusinessIdentity = {
  storeName: "",
  tagline: "",
  logoUrl: "",
  faviconUrl: "",
  supportPhone: "",
  whatsappNumber: "",
  supportEmail: "",
  storeAddress: "",
  storeBin: "",
  tradeLicence: "",
  socialLinks: EMPTY_SOCIAL_LINKS,
};

/**
 * Neutral display name for a fresh install whose merchant has not
 * set general.store_name yet. Deliberately NOT the platform's name:
 * a client install must never brand itself "Advance Ecommerce"
 * just because setup is unfinished (the admin shell, login pages
 * and titles all resolve through displayStoreName below).
 */
export const FALLBACK_STORE_NAME = {
  bn: "আমার দোকান",
  en: "My Store",
} as const;

/**
 * The store name as a human surface should print it: the merchant's
 * configured name when set, otherwise the neutral localized
 * fallback above. Every brand lockup / title / export header
 * resolves through this so the fallback decision lives in one place.
 */
export function displayStoreName(
  storeName: string | null | undefined,
  locale: "bn" | "en" = "bn",
): string {
  const name = storeName?.trim() ?? "";
  return name !== "" ? name : FALLBACK_STORE_NAME[locale];
}

/** First grapheme of a display name, upper-cased — the monogram
 *  tile letter when no logo is configured. Grapheme-safe via
 *  Array.from so non-Latin names don't split a surrogate pair. */
export function storeMonogram(displayName: string): string {
  const first = Array.from(displayName.trim())[0] ?? "";
  return first.toUpperCase();
}

/**
 * Non-empty social URLs in a stable order — the JSON-LD `sameAs`
 * list and any "follow us" row. Empty when nothing is configured,
 * so callers can omit the key/row entirely (never emit `sameAs: []`).
 */
export function socialLinkUrls(links: SocialLinks): string[] {
  const urls = [links.facebook, links.instagram, links.youtube, links.tiktok]
    .map((url) => url.trim())
    .filter((url) => url !== "");
  return [...new Set(urls)];
}
