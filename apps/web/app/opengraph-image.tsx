/**
 * Dynamic default share card (W4, 2026-12-19).
 *
 * The homepage shipped NO og:image whenever the merchant had set
 * neither seo.default_og_image nor a logo (the live KIRON demo:
 * Facebook/WhatsApp shares rendered blank). Root + home metadata
 * now fall back to this route, which renders the merchant's store
 * name (Business Identity, neutral fallback) as a 1200×630 card
 * via next/og. Dynamic on purpose: snapshot pushes are text-only,
 * so a new binary PNG in public/ would never reach production —
 * the same trap that 404'd the self-hosted fonts live.
 */
import { ImageResponse } from "next/og";
import { getBusinessIdentity } from "@/identity/business-identity";
import { displayStoreName } from "@/identity/types";

export const runtime = "nodejs";
export const alt = "Store";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OpenGraphImage() {
  const identity = await getBusinessIdentity().catch(() => null);
  // English fallback: the ImageResponse default font has no Bengali
  // glyphs, so an unset name must not render as tofu boxes. A
  // merchant-set name is printed exactly as configured.
  const storeName = displayStoreName(identity?.storeName, "en");
  const tagline = identity?.tagline?.trim() ?? "";
  const monogram = Array.from(storeName.trim())[0]?.toUpperCase() ?? "S";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#ffffff",
          color: "#111111",
          padding: "80px",
          textAlign: "center",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: "120px",
            height: "120px",
            borderRadius: "28px",
            backgroundColor: "#111111",
            color: "#ffffff",
            fontSize: "64px",
            fontWeight: 700,
            marginBottom: "40px",
          }}
        >
          {monogram}
        </div>
        <div
          style={{
            display: "flex",
            fontSize: "76px",
            fontWeight: 700,
            lineHeight: 1.15,
            maxWidth: "1000px",
          }}
        >
          {storeName}
        </div>
        {tagline ? (
          <div
            style={{
              display: "flex",
              fontSize: "34px",
              color: "#555555",
              marginTop: "24px",
              maxWidth: "900px",
            }}
          >
            {tagline}
          </div>
        ) : null}
      </div>
    ),
    { ...size },
  );
}
