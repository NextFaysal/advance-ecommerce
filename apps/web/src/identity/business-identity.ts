/**
 * Business identity resolver — server-side only.
 *
 * One read of every identity setting (Admin → Settings → Store
 * Branding & Profile) for the consumers that used to each fan out
 * their own getSetting calls: src/seo/store.ts (layout metadata,
 * home JSON-LD) and the admin settings page (card initials,
 * including the non-public BIN). The storefront shell is a client
 * component and gets the public subset through
 * GET /api/v1/public/settings instead.
 *
 * Fail-soft by construction: each key resolves independently and a
 * failed/empty read becomes "" ("not configured") — identity data
 * must never take a page down. No secrets are read here; the only
 * non-public value is storeBin (general.store_bin), which callers
 * must keep out of public payloads (see src/identity/types.ts).
 */
import { getSetting } from "@/lib/settings";
import type { BusinessIdentity } from "./types";

export const IDENTITY_SETTING_KEYS = {
  storeName: "general.store_name",
  tagline: "general.tagline",
  logoUrl: "branding.logo_url",
  faviconUrl: "branding.favicon_url",
  supportPhone: "general.support_phone",
  whatsappNumber: "general.whatsapp_number",
  supportEmail: "general.support_email",
  storeAddress: "general.store_address",
  storeBin: "general.store_bin",
  tradeLicence: "general.trade_licence",
  facebookUrl: "social.facebook_url",
  instagramUrl: "social.instagram_url",
  youtubeUrl: "social.youtube_url",
  tiktokUrl: "social.tiktok_url",
} as const;

async function read(key: string): Promise<string> {
  try {
    return (await getSetting(key))?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function getBusinessIdentity(): Promise<BusinessIdentity> {
  const [
    storeName,
    tagline,
    logoUrl,
    faviconUrl,
    supportPhone,
    whatsapp,
    supportEmail,
    storeAddress,
    storeBin,
    tradeLicence,
    facebook,
    instagram,
    youtube,
    tiktok,
  ] = await Promise.all([
    read(IDENTITY_SETTING_KEYS.storeName),
    read(IDENTITY_SETTING_KEYS.tagline),
    read(IDENTITY_SETTING_KEYS.logoUrl),
    read(IDENTITY_SETTING_KEYS.faviconUrl),
    read(IDENTITY_SETTING_KEYS.supportPhone),
    read(IDENTITY_SETTING_KEYS.whatsappNumber),
    read(IDENTITY_SETTING_KEYS.supportEmail),
    read(IDENTITY_SETTING_KEYS.storeAddress),
    read(IDENTITY_SETTING_KEYS.storeBin),
    read(IDENTITY_SETTING_KEYS.tradeLicence),
    read(IDENTITY_SETTING_KEYS.facebookUrl),
    read(IDENTITY_SETTING_KEYS.instagramUrl),
    read(IDENTITY_SETTING_KEYS.youtubeUrl),
    read(IDENTITY_SETTING_KEYS.tiktokUrl),
  ]);
  return {
    storeName,
    tagline,
    logoUrl,
    faviconUrl,
    supportPhone,
    // Dedicated WhatsApp number wins; the support phone is the
    // fallback so existing installs keep their floating button.
    whatsappNumber: whatsapp || supportPhone,
    supportEmail,
    storeAddress,
    storeBin,
    tradeLicence,
    socialLinks: { facebook, instagram, youtube, tiktok },
  };
}
