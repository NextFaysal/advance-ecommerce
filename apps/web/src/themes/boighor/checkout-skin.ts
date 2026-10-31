/**
 * Boighor CheckoutSkin — doc 27 T-C.
 *
 * 2026-11-01 checkout design refresh: 16px fields at 52px height
 * (no iOS focus zoom), larger payment/slot tiles, elevated cards.
 *
 * The checkout page resolves its three class constants from the
 * active package's skin (skin-registry.ts) — logic is untouched.
 * This package's skin follows the catalogue layout: white inputs
 * with a light border and the package's 0.5rem radius, a blue
 * focus ring (under this package the platform's primary/ring
 * tokens ARE the blue), payment tiles with a pale-blue selected
 * fill (the package's surface tint, #EAF2FB) plus the blue ring,
 * and slot cards in the same family. Sizes keep Aurora's heights
 * so the checkout's layout rhythm is unchanged.
 */
import type { CheckoutSkin } from "../slots";

export const BOIGHOR_CHECKOUT_SKIN: CheckoutSkin = {
  INPUT_CLASS:
    "h-[52px] w-full rounded-xl border border-input bg-card px-4 text-base text-text-main shadow-sm outline-none transition placeholder:text-text-subtle focus:border-primary focus:ring-2 focus:ring-ring/30 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60",
  PAYMENT_TILE_CLASS:
    "flex min-h-[64px] w-full cursor-pointer items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-3 shadow-sm transition duration-200 focus-within:ring-2 focus-within:ring-ring/40 has-[:checked]:border-primary has-[:checked]:bg-surface-2 has-[:checked]:ring-2 has-[:checked]:ring-ring/40 hover:border-primary/60",
  SLOT_CARD_CLASS:
    "flex min-h-[60px] w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-input bg-card px-3.5 py-3 text-left shadow-sm transition duration-200 focus-within:ring-2 focus-within:ring-ring/40 has-[:checked]:border-primary has-[:checked]:bg-surface-2 has-[:checked]:ring-2 has-[:checked]:ring-ring/40 hover:border-primary/60",
  // P4 surfaces (doc 32): section cards step the catalogue radius up
  // one notch (rounded-xl), same border/shadow language; the summary
  // panel sits on the package's surface tint (bg-surface-2, the
  // selected-tile fill); CTAs keep the platform brand-gradient (blue
  // under this package) at the family's rounded-lg; the sticky bar
  // keeps the platform geometry with a neutral shadow.
  SECTION_CARD_CLASS:
    "rounded-3xl border border-input bg-card p-4 shadow-sm sm:p-6",
  SUMMARY_PANEL_CLASS:
    "rounded-3xl border border-input bg-surface-2 p-4 shadow-sm sm:p-6",
  PRIMARY_CTA_CLASS:
    "brand-gradient h-[52px] sm:h-14 w-full rounded-xl text-base font-bold text-white shadow-lg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
  STICKY_BAR_CLASS:
    "fixed inset-x-0 bottom-0 z-40 border-t border-input bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur lg:hidden",
  STICKY_CTA_CLASS:
    "brand-gradient flex h-[52px] shrink-0 items-center gap-1.5 rounded-xl px-5 sm:px-6 text-sm font-bold text-white shadow-md transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
};
