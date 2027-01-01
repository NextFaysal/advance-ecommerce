import { NextResponse } from "next/server";
import { getPublicSettings, getSettingsVersion } from "@/lib/settings";
import { versionedAssetUrl } from "@/identity/asset-url";
import { catalogCacheHeaders } from "@/lib/http-cache";

// Perf wave (2026-12-06): the payload is identical for every
// visitor, so the CDN may cache it. Wave I1 (2026-12-29): TTL cut
// 300+600 → 30s fresh + 60s SWR — this payload carries the store
// name/logo/menus, and the owner watched edits take 5–15 min to
// appear as memo + ISR + CDN windows stacked. 30s still absorbs
// page-load bursts at the edge; origin cost is one memoised read. The error fallback
// below keeps NO cache headers, so a transient failure never gets
// pinned at the edge.
//
// force-dynamic STAYS (the pattern every cached public route in
// this codebase uses): dropping it was tried in this wave and the
// build's prerender manifest showed Next baking the route at build
// time — with no DB reachable in the build environment it baked
// the catch-fallback payload itself, which would have frozen the
// settings response until the next deploy. The s-maxage headers
// provide the intended edge caching on top of a dynamic origin.
export const dynamic = "force-dynamic";

// RBAC audit M-2: the embedded `settings` map is served through this
// explicit allowlist ONLY — never the raw getPublicSettings() map.
// The list is the benign public key set: the isPublic defaults in
// src/lib/settings.ts (store identity, branding, SEO defaults,
// shipping charges, storage.cdn_url, email.from_name), the theme
// catalogue document (theme.catalog, written isPublic by
// saveThemeCatalog), and the CMS site-content documents (written
// isPublic by saveSiteContent for public storefront rendering; also
// served by /api/v1/public/site-content). The only HTTP consumer of
// this endpoint (app/storefront-shell.tsx) reads the named fields
// below, not arbitrary map keys — no consumer reads a key outside
// this list from the embedded map. getPublicSettings() additionally
// re-checks isSecretSettingKey, so a secret-classified key cannot
// reach this filter in the first place.
const PUBLIC_SETTINGS_ALLOWLIST: ReadonlySet<string> = new Set([
  "general.locale",
  "general.currency",
  "general.timezone",
  "general.store_name",
  "general.support_phone",
  "general.support_email",
  "general.store_address",
  // Business identity (identity core slice): public display data
  // only. general.store_bin is deliberately NOT here — it stays
  // non-public (admin card + invoices).
  "general.tagline",
  "general.whatsapp_number",
  "general.trade_licence",
  "general.show_developer_credit",
  "social.facebook_url",
  "social.instagram_url",
  "social.youtube_url",
  "social.tiktok_url",
  "branding.logo_url",
  "branding.favicon_url",
  "seo.default_description_bn",
  "seo.default_description_en",
  "seo.default_og_image",
  "storage.cdn_url",
  "email.from_name",
  "shipping.inside_dhaka_poisha",
  "shipping.outside_dhaka_poisha",
  "shipping.pickup_poisha",
  "shipping.free_above_poisha",
  "shipping.cod_fee_poisha",
  "shipping.weight_slabs",
  // Courier on/off flags (benign booleans) so the footer only
  // advertises delivery partners that are actually enabled.
  "courier.steadfast.enabled",
  "courier.pathao.enabled",
  "courier.redx.enabled",
  "courier.paperfly.enabled",
  "courier.ecourier.enabled",
  "theme.catalog",
  "cms.menu.header",
  "cms.menu.footer",
  "cms.home.hero_slides",
]);

function allowlistedSettings(settings: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (PUBLIC_SETTINGS_ALLOWLIST.has(key)) out[key] = value;
  }
  return out;
}

export async function GET() {
  try {
    const settings = await getPublicSettings();
    // Wave I1: ?v=<branding rows' updatedAt> so a logo/favicon
    // replaced at the same URL busts browser/CDN image caches.
    const brandingVersion = await getSettingsVersion([
      "branding.logo_url",
      "branding.favicon_url",
    ]);
    const logoUrl = versionedAssetUrl(settings["branding.logo_url"] || "", brandingVersion);
    const faviconUrl = versionedAssetUrl(settings["branding.favicon_url"] || "", brandingVersion);
    return NextResponse.json(
      {
        data: {
          storeName: settings["general.store_name"] || "",
          logoUrl,
          faviconUrl,
          supportPhone: settings["general.support_phone"] || "",
          supportEmail: settings["general.support_email"] || "",
          storeAddress: settings["general.store_address"] || "",
          tagline: settings["general.tagline"] || "",
          // Dedicated WhatsApp number, falling back to the support
          // phone (the pre-existing floating-button behaviour).
          whatsappNumber:
            settings["general.whatsapp_number"] || settings["general.support_phone"] || "",
          tradeLicence: settings["general.trade_licence"] || "",
          // Default ON: only an explicit "false" hides the credit.
          showDeveloperCredit: settings["general.show_developer_credit"] !== "false",
          socialLinks: {
            facebook: settings["social.facebook_url"] || "",
            instagram: settings["social.instagram_url"] || "",
            youtube: settings["social.youtube_url"] || "",
            tiktok: settings["social.tiktok_url"] || "",
          },
          currency: settings["general.currency"] || "BDT",
          locale: settings["general.locale"] || "bn",
          settings: {
            ...allowlistedSettings(settings),
            ...(settings["branding.logo_url"] ? { "branding.logo_url": logoUrl } : {}),
            ...(settings["branding.favicon_url"] ? { "branding.favicon_url": faviconUrl } : {}),
          },
        },
      },
      { headers: catalogCacheHeaders(30, 60) },
    );
  } catch (err) {
    return NextResponse.json({
      data: {
        storeName: "",
        logoUrl: "",
        faviconUrl: "",
        supportPhone: "",
        supportEmail: "",
        storeAddress: "",
        tagline: "",
        whatsappNumber: "",
        tradeLicence: "",
        showDeveloperCredit: true,
        socialLinks: { facebook: "", instagram: "", youtube: "", tiktok: "" },
        currency: "BDT",
        locale: "bn",
        settings: {},
      },
    });
  }
}
