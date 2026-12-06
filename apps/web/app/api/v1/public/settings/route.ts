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
          settings,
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
