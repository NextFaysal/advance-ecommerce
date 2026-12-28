/**
 * GET /api/pwa-manifest/[segment] — dynamic PWA manifests.
 *
 * The installable apps (storefront, owner, rider, warehouse) used
 * to ship static public/*.webmanifest files whose name was the
 * PLATFORM's — a client install would install as "Advance
 * Ecommerce" no matter what the store was called. The manifest is
 * now generated per request from Business Identity: name and
 * short_name are the merchant's store name (neutral localized
 * fallback when unset), everything else (scope, start_url, icons,
 * shortcuts) matches the old static files segment for segment.
 * The static files remain in public/ with neutral names only as a
 * direct-hit fallback; nothing references them any more.
 */
import { NextResponse } from "next/server";
import { getBusinessIdentity } from "@/identity/business-identity";
import { getSettingsVersion } from "@/lib/settings";
import { versionedAssetUrl } from "@/identity/asset-url";
import { displayStoreName } from "@/identity/types";
import { getStoreDefaultLocale } from "@/i18n/server";

export const dynamic = "force-dynamic";

const ICONS = [
  { purpose: "any", sizes: "192x192", src: "/icons/icon-192.png", type: "image/png" },
  { purpose: "any", sizes: "512x512", src: "/icons/icon-512.png", type: "image/png" },
  { purpose: "maskable", sizes: "512x512", src: "/icons/icon-maskable-512.png", type: "image/png" },
];

interface SegmentDef {
  /** Name prefix for the staff segment apps ("" = the store itself). */
  label: string;
  shortName: string;
  description: string;
  categories: string[];
  scope: string;
  startUrl: string;
  shortcuts?: Array<{ name: string; short_name: string; url: string; icons: typeof ICONS }>;
}

const SEGMENTS: Record<string, SegmentDef> = {
  store: {
    label: "",
    shortName: "",
    description: "Online shopping with home delivery and cash on delivery across Bangladesh.",
    categories: ["shopping", "business"],
    scope: "/",
    startUrl: "/",
    shortcuts: [
      { name: "New Order", short_name: "New Order", url: "/admin/orders?action=new", icons: [ICONS[0]!] },
      { name: "Orders", short_name: "Orders", url: "/admin/orders", icons: [ICONS[0]!] },
      { name: "Scan", short_name: "Scan", url: "/admin/scan", icons: [ICONS[0]!] },
    ],
  },
  owner: {
    label: "Owner",
    shortName: "Owner",
    description: "Owner summary — today's sales, orders and pending work, with links into the full admin.",
    categories: ["business", "finance"],
    scope: "/owner/",
    startUrl: "/owner",
  },
  rider: {
    label: "Rider",
    shortName: "Rider",
    description: "Own-rider delivery app — today's deliveries, pickup/delivered actions, COD collection.",
    categories: ["business", "productivity"],
    scope: "/rider/",
    startUrl: "/rider",
  },
  warehouse: {
    label: "Warehouse",
    shortName: "Warehouse",
    description: "Warehouse scanner — pick lists, scan-to-tick packing, ship handover scan.",
    categories: ["business", "productivity"],
    scope: "/warehouse/",
    startUrl: "/warehouse",
  },
};

export async function GET(
  _request: Request,
  { params }: { params: { segment: string } },
) {
  const segment = SEGMENTS[params.segment];
  if (!segment) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Unknown manifest segment." } },
      { status: 404 },
    );
  }
  const [identity, locale] = await Promise.all([
    getBusinessIdentity().catch(() => null),
    getStoreDefaultLocale().catch(() => "bn" as const),
  ]);
  const store = displayStoreName(identity?.storeName, locale);
  const name = segment.label ? `${segment.label} — ${store}` : store;
  // Home-screen label: the segment word for staff apps, otherwise
  // the store name's first word capped to a label-friendly length.
  const shortName =
    segment.shortName ||
    Array.from(store.split(/\s+/)[0] ?? store).slice(0, 12).join("");
  const rawLogoUrl = identity?.logoUrl?.trim() ?? "";
  const logoUrl = rawLogoUrl
    ? versionedAssetUrl(rawLogoUrl, await getSettingsVersion(["branding.logo_url"]))
    : "";
  return NextResponse.json(
    {
      name,
      short_name: shortName,
      description:
        params.segment === "store" && identity?.tagline
          ? identity.tagline
          : segment.description,
      lang: locale,
      dir: "ltr",
      display: "standalone",
      orientation: "portrait",
      scope: segment.scope,
      start_url: segment.startUrl,
      // Neutral chrome (W4): merchant themes vary; the old indigo
      // platform default clashed with e.g. Bazaar orange/green.
      theme_color: "#FFFFFF",
      background_color: "#FFFFFF",
      categories: segment.categories,
      icons: logoUrl
        ? [{ purpose: "any", sizes: "any", src: logoUrl }, ...ICONS]
        : ICONS,
      ...(segment.shortcuts ? { shortcuts: segment.shortcuts } : {}),
    },
    {
      headers: {
        "Content-Type": "application/manifest+json",
        // Wave I1: 60s (was 300) so a logo/name edit reaches new
        // installs quickly; no-store would defeat install caching.
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
      },
    },
  );
}
