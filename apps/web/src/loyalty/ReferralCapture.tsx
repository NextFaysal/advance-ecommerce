"use client";

/**
 * ReferralCapture — Wave 4B. Mounted by app/storefront-shell.tsx on
 * storefront routes only (the shell renders children bare on /admin
 * and /offline, so this never runs there), beside ResellerRefCapture
 * and AffiliateCapture.
 *
 * On every storefront navigation, a ?referral=CODE query param is
 * captured into localStorage (src/loyalty/referral-capture.ts) with
 * the capture timestamp; the checkout page later reads it back —
 * while it is inside the configured window — and includes it in the
 * order create payload, and the server binds the referee to the
 * code's owner inside the order-create transaction.
 *
 * The param is ?referral= — deliberately NOT ?ref=: that param
 * belongs to the reseller programme (wave 6).
 *
 * Reads window.location directly instead of useSearchParams so no
 * Suspense boundary is needed anywhere and SSR is untouched: this
 * component renders null and only acts in an effect after hydration.
 */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { normalizeReferralCode, storeReferralCode } from "./referral-capture";

export default function ReferralCapture() {
  const pathname = usePathname();
  useEffect(() => {
    try {
      const referral = new URLSearchParams(window.location.search).get("referral");
      const code = normalizeReferralCode(referral);
      if (code) storeReferralCode(code);
    } catch {
      // Attribution is best-effort — a capture failure must never
      // surface on a storefront page.
    }
  }, [pathname]);
  return null;
}
