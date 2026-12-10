import { NextResponse } from "next/server";
import { getPublicSettings } from "@/lib/settings";
import { catalogCacheHeaders } from "@/lib/http-cache";

// Perf wave (2026-12-06): the payload is identical for every
// visitor, so the CDN may cache it (300s fresh + 600s SWR, the same
// window as the public catalog routes), and getPublicSettings()
// itself is backed by a 30s in-process memo. Settings edits
// tolerate this staleness exactly like the other public routes:
// display data only, nothing here gates a write. The error fallback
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
    return NextResponse.json(
      {
        data: {
          storeName: settings["general.store_name"] || "Advance Ecommerce",
          logoUrl: settings["branding.logo_url"] || "",
          faviconUrl: settings["branding.favicon_url"] || "",
          supportPhone: settings["general.support_phone"] || "",
          supportEmail: settings["general.support_email"] || "",
          storeAddress: settings["general.store_address"] || "",
          currency: settings["general.currency"] || "BDT",
          locale: settings["general.locale"] || "bn",
          settings: allowlistedSettings(settings),
        },
      },
      { headers: catalogCacheHeaders(300, 600) },
    );
  } catch (err) {
    return NextResponse.json({
      data: {
        storeName: "Advance Ecommerce",
        logoUrl: "",
        faviconUrl: "",
        supportPhone: "",
        supportEmail: "",
        storeAddress: "",
        currency: "BDT",
        locale: "bn",
        settings: {},
      },
    });
  }
}
