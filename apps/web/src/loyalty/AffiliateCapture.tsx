"use client";

/**
 * AffiliateCapture — Wave 3B, click recording Phase 6. Mounted by app/storefront-shell.tsx on
 * storefront routes only (the shell renders children bare on /admin
 * and /offline, so this never runs there), beside ResellerRefCapture.
 *
 * On every storefront navigation, a ?aff=CODE query param is captured
 * into localStorage (src/loyalty/attribution.ts) with the capture
 * timestamp; the checkout page later reads it back — while it is
 * inside the 30-day window — and includes it in the order create
 * payload, and the server turns it into Order.affiliatePartnerId.
 *
 * Phase 6: the landing also records a SERVER click
 * (POST /api/v1/public/affiliate/click — flag ON + ACTIVE partner
 * only, hashed IP/UA, deduped server-side) and stores the returned
 * clickId via storeAffiliateClick, so checkout forwards
 * affiliateClickId and the create transaction freezes click-proof
 * attribution. One POST per (code, pathname) per tab session — the
 * server dedupe window is the real guard, this just avoids chatter
 * on in-session navigations that keep ?aff= in the URL. A failed or
 * refused recording (programme off, unknown code, offline) leaves
 * code-only attribution exactly as before.
 *
 * Reads window.location directly instead of useSearchParams so no
 * Suspense boundary is needed anywhere and SSR is untouched: this
 * component renders null and only acts in an effect after hydration.
 */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  normalizeAffiliateCode,
  storeAffiliateClick,
  storeAffiliateCode,
} from "./attribution";

const CLICK_SESSION_PREFIX = "advance-ecommerce:affiliate-click-sent:";

export default function AffiliateCapture() {
  const pathname = usePathname();
  useEffect(() => {
    try {
      const aff = new URLSearchParams(window.location.search).get("aff");
      const code = normalizeAffiliateCode(aff);
      if (!code) return;
      storeAffiliateCode(code);

      const sessionKey = `${CLICK_SESSION_PREFIX}${code}:${window.location.pathname}`;
      try {
        if (window.sessionStorage.getItem(sessionKey)) return;
        window.sessionStorage.setItem(sessionKey, "1");
      } catch {
        // Session storage unavailable — the server dedupe still applies.
      }

      void fetch("/api/v1/public/affiliate/click", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          landingPath: window.location.pathname,
          referrer: document.referrer || undefined,
        }),
        keepalive: true,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((payload: { data?: { recorded?: boolean; clickId?: string } } | null) => {
          if (payload?.data?.recorded && payload.data.clickId) {
            storeAffiliateClick(payload.data.clickId, code);
          }
        })
        .catch(() => {
          // Best-effort — code-only attribution remains.
        });
    } catch {
      // Attribution is best-effort — a capture failure must never
      // surface on a storefront page.
    }
  }, [pathname]);
  return null;
}
