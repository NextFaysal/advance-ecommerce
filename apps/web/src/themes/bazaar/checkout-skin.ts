/**
 * Bazaar CheckoutSkin — doc 24 wave T7 / doc 25 wave S4b.
 *
 * 2026-11-01 checkout design refresh: 16px fields at 52px height
 * (no iOS focus zoom), larger payment/slot tiles, elevated cards.
 *
 * The checkout page resolves its class constants from the active
 * package's skin (skin-registry.ts) — logic is untouched.
 *
 * Bundle E (Bazaar responsive rebuild, 2026-12-09) — identity pass:
 * this skin previously borrowed the DEFAULT design's language —
 * the pale-blue selected fill #E8F0FE (a Google-blue tint, not a
 * Bazaar tone) on payment tiles, slot cards AND the summary panel,
 * and rounded-xl/2xl radii that drift from this package's token
 * radius family. Every slot now expresses the Bazaar identity
 * through the token utilities the contract offers:
 * - primary / ring tokens ARE Bazaar orange #F5801F under this
 *   package (tokens.ts), so focus rings, selected-tile borders and
 *   hover borders below resolve orange with no hard-coded hex;
 * - the selected-tile / selected-slot / summary fill is the
 *   package's warm cream tint via the `secondary` token
 *   (--secondary = #FDF1E3), replacing #E8F0FE everywhere;
 * - `brand-gradient` resolves through the --brand-gradient token
 *   to this package's orange → amber gradient on both CTAs;
 * - radii sit in the token family anchored on --radius = 0.375rem
 *   (~6px): rounded-md (6px) for inputs + CTAs, rounded-lg (10px)
 *   for tiles, slot cards, section cards and the summary panel —
 *   no rounded-xl/2xl left in this skin.
 *
 * SKIN WIRING VERDICT (verified against app/(store)/checkout/
 * page.tsx, Bundle E): the page DOES consume all eight keys —
 * INPUT_CLASS (every field), PAYMENT_TILE_CLASS, SLOT_CARD_CLASS,
 * SECTION_CARD_CLASS (the four step sections), SUMMARY_PANEL_CLASS,
 * PRIMARY_CTA_CLASS, STICKY_BAR_CLASS + STICKY_CTA_CLASS. The
 * sticky bar's content clearance is PAGE-owned, not the skin's:
 * the page <main> carries pb-36 lg:pb-16, which clears this bar's
 * bottom-0 lg:hidden geometry — no padding belongs in this skin.
 * Surfaces that IGNORE the skin (page-owned, outside the contract —
 * NOT fixed here; they need a shared-page wiring change): the hero
 * header card (rounded-[28px], bg-brand-100/60 blob, brand-50/700
 * badge), the progress step-nav chips, the four step-heading
 * numeral chips (bg-brand-600, rounded-2xl), the summary panel's
 * inner chips/badges/secure note, and every accent-brand-600 radio
 * + selected-chip state. Those use the `brand-*` palette, which
 * tailwind.config.js defines as STATIC indigo hexes (#4F46E5 …) —
 * not theme tokens — so they render indigo under EVERY package.
 * Minimal shared fix (for the checkout-page owner, not this skin):
 * either add skin slots for the heading chip / hero surfaces, or
 * repoint those page classes from brand-* to the token utilities
 * (bg-primary, bg-secondary, text-primary) so they follow the
 * active package's tokens like this skin does.
 */
import type { CheckoutSkin } from "../slots";

export const BAZAAR_CHECKOUT_SKIN: CheckoutSkin = {
  INPUT_CLASS:
    "h-[52px] w-full rounded-md border border-input bg-card px-4 text-base text-text-main shadow-sm outline-none transition placeholder:text-text-subtle focus:border-primary focus:ring-2 focus:ring-ring/30 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60",
  PAYMENT_TILE_CLASS:
    "flex min-h-[64px] w-full cursor-pointer items-center gap-3 rounded-lg border border-input bg-card px-3.5 py-3 shadow-sm transition duration-200 focus-within:ring-2 focus-within:ring-ring/40 has-[:checked]:border-primary has-[:checked]:bg-secondary has-[:checked]:ring-2 has-[:checked]:ring-ring/40 hover:border-primary/60",
  SLOT_CARD_CLASS:
    "flex min-h-[60px] w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-input bg-card px-3.5 py-3 text-left shadow-sm transition duration-200 focus-within:ring-2 focus-within:ring-ring/40 has-[:checked]:border-primary has-[:checked]:bg-secondary has-[:checked]:ring-2 has-[:checked]:ring-ring/40 hover:border-primary/60",
  // P4 surfaces (doc 32), Bundle E radius/identity pass: section
  // cards and the summary panel sit one radius step up from the
  // fields (rounded-lg in the token family) with the same
  // border/shadow language; the summary panel wears the package's
  // warm cream tint (the `secondary` token — the same fill as a
  // selected payment tile) so the money panel reads apart from the
  // form; CTAs keep the package brand-gradient (orange → amber
  // under this package) at the family's rounded-md; the sticky bar
  // keeps its geometry with a shadow tinted by the package's text
  // colour (#1E2A32), matching tokens.ts' shadow language.
  SECTION_CARD_CLASS:
    "rounded-lg border border-input bg-card p-4 shadow-sm sm:p-6",
  SUMMARY_PANEL_CLASS:
    "rounded-lg border border-input bg-secondary p-4 shadow-sm sm:p-6",
  PRIMARY_CTA_CLASS:
    "brand-gradient h-[52px] sm:h-14 w-full rounded-md text-base font-bold text-white shadow-lg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
  STICKY_BAR_CLASS:
    "fixed inset-x-0 bottom-0 z-40 border-t border-input bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(30,42,50,0.08)] backdrop-blur lg:hidden",
  STICKY_CTA_CLASS:
    "brand-gradient flex h-[52px] shrink-0 items-center gap-1.5 rounded-md px-5 sm:px-6 text-sm font-bold text-white shadow-md transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
};
