"use client";
// Landing sticky-bar stack registration (demo defect fix,
// 2026-12-28, evening follow-up): the landing/funnel sticky bar
// (LandingView's sticky_bar section, fixed bottom-0, z-40,
// md:hidden) had the same exposure the cart/checkout bars had —
// the consent banner (z-50, rendered by the root tracking shell
// on /lp and /f too) covered it completely on phones until the
// visitor answered the banner. LandingView itself is
// server-friendly and shared with the admin preview, so this
// tiny client island does the publishing: while a sticky bar
// with a resolvable offer is mounted, it registers the bar's
// top-edge offset in the shared bottom-bar registry
// (buy-bar-presence.ts) and the banner stacks above the bar.
// In the admin preview no banner renders, so registering there
// is harmless; cleanup on unmount clears it either way.
import { useEffect } from "react";
import { setBottomBarStack } from "@/storefront-ux/buy-bar-presence";
import { ABOVE_LANDING_BAR_FLUSH_MOBILE_CLASS } from "@/storefront-ux/responsive";

export function LandingStickyBarStack() {
  useEffect(() => {
    setBottomBarStack("landing-bar", ABOVE_LANDING_BAR_FLUSH_MOBILE_CLASS);
    return () => setBottomBarStack("landing-bar", null);
  }, []);
  return null;
}
