/**
 * Aurora CheckoutSkin — doc 25 §1.4 / wave S3b; surfaces doc 32 P4.
 *
 * 2026-11-01 checkout design refresh: 16px fields at 52px height
 * (no iOS focus zoom), larger 64px payment tiles / 60px slot cards,
 * elevated 28px section + summary cards on the 2xl family radius.
 *
 * The checkout page's styling constants, with their values copied
 * verbatim from app/(store)/checkout/page.tsx (where the original
 * three lived as page-local constants before S3b, and where the five
 * P4 surface strings were hardcoded until P4). The checkout page
 * consumes them from the resolved skin; for Aurora the strings —
 * and therefore every rendered class — are identical to before.
 *
 * Aurora's skin is typed ResolvedCheckoutSkin (all eight keys):
 * it is the registry's per-key fallback for every other package,
 * so its completeness is a compile-time guarantee, not a hope.
 *
 * Data only (plain strings): safe in any bundle, and the exact
 * values a future package's skin overrides key-by-key.
 */
import type { ResolvedCheckoutSkin } from "../slots";

export const AURORA_CHECKOUT_SKIN: ResolvedCheckoutSkin = {
  // Responsive pass (Design v3 §3): single-column flow at every width,
  // 44px+ touch targets (h-12 fields, 52px payment tiles), numeric keypad
  // hint on the phone field, and a sticky order-summary bar on small
  // screens (real cart totals). Field names/values and validation are
  // exactly as before.
  INPUT_CLASS:
    "h-[52px] w-full rounded-2xl border border-border bg-card px-4 text-base text-text-main shadow-sm outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 focus-visible:ring-2 focus-visible:ring-brand-500/40",
  PAYMENT_TILE_CLASS:
    "flex min-h-[64px] w-full cursor-pointer items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3 transition hover:border-brand-400 focus-within:ring-2 focus-within:ring-brand-500/40 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:checked]:ring-2 has-[:checked]:ring-brand-500/40",
  // Delivery-slot radio cards (OD3): same checked-tile language as the
  // payment tiles, sized for a Bn label + En/time line.
  SLOT_CARD_CLASS:
    "flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3 transition hover:border-brand-400 focus-within:ring-2 focus-within:ring-brand-500/40 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:checked]:ring-2 has-[:checked]:ring-brand-500/40",
  // P4 surface tokens — the strings below are the checkout page's
  // pre-P4 hardcoded surfaces, verbatim (zero visual delta). The
  // summary value is surface only: the page appends its sticky-rail
  // positioning classes (lg:sticky lg:top-6 …) itself.
  SECTION_CARD_CLASS:
    "rounded-[28px] border border-border bg-card p-4 shadow-card sm:p-6",
  SUMMARY_PANEL_CLASS:
    "rounded-[28px] border border-border bg-card p-4 shadow-card sm:p-6",
  PRIMARY_CTA_CLASS:
    "brand-gradient h-[52px] sm:h-14 w-full rounded-2xl text-base font-bold text-white shadow-lg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
  STICKY_BAR_CLASS:
    "fixed inset-x-0 bottom-16 z-40 border-t border-border bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(49,46,129,0.08)] backdrop-blur lg:hidden",
  STICKY_CTA_CLASS:
    "brand-gradient flex h-[52px] shrink-0 items-center gap-1.5 rounded-2xl px-5 sm:px-6 text-sm font-bold text-white shadow-md transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60",
};
