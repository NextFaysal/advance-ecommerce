// Pricing pipeline — single source of truth for totals, integer poisha only.
// Pipeline (platform spec): subtotal -> item discounts -> coupon/campaign ->
// shipping -> COD fee -> tax/VAT -> grand total.
// The arithmetic runs through the Money value object (src/lib/money,
// OOP pilot P1): amounts are wrapped at entry and unwrapped into the
// plain-number breakdown at exit, so every caller's shape is unchanged
// and the stage clamps below read as the value object's min/max rules.
// SERVER-SIDE RE-VALIDATION (mandatory, not yet wired to an API route):
//   1. Re-fetch every variant price + stock from the DB; never trust client prices.
//   2. Re-apply coupon rules (expiry, min cart, product/category scope, usage limit).
//   3. Re-compute shipping by zone/weight and COD fee by payment method.
//   4. If any client total differs, reject with the server total, do not silently adjust.
//   5. Create the order inside one DB transaction (see orders/SCHEMA-ADDITIONS.md).
//
// DISCOUNT COMPOSITION MAP (OOP pilot P3 survey, 2026-12-07):
// This function COMPOSES pre-computed amounts; it does not evaluate
// any discount mechanism. Each mechanism lives in its own module and
// reaches this pipeline as a scalar (or never reaches it at all):
//   coupon      — evaluated by evaluateOrderCoupon (checkout/
//                 order-enrichment) -> applyCoupon -> calculateDiscount
//                 (marketing/service, marketing/coupon): eligibility,
//                 percent(floor)/fixed caps, free-shipping zeroes the
//                 shipping input instead of discounting merchandise.
//   tier        — tierDiscountForBasePoisha (marketing/membership-
//                 tiers) on the POST-coupon base, computed only by
//                 the public orders route; here it is merely clamped
//                 to the post-coupon remainder.
//   subscription— manual-create only: bps off the FULL subtotal,
//                 folded into couponDiscountPoisha by that caller
//                 (different base semantics from the tier — pre-folded
//                 on purpose, not a pipeline stage).
//   gift card   — a stored-value TENDER (post-tax stage below), not
//                 a discount; never reduces the taxable base.
//   flash sale  — display only: getLiveFlashSale prices storefront
//                 sections; the charged unit price is always the
//                 variant's pricePoisha (orders/repository snapshots).
//   bundle      — no discount math: a bundle variant's own
//                 pricePoisha is its price; components set stock only.
//   compareAt   — display strike-through; the cart page preview
//                 derives a per-unit difference from it client-side,
//                 but the server order path never sees it.
//   funnel bump — offerDiscountPoisha (funnels/offer) reduces the
//                 bump line's unit price before the subtotal exists.
// P3 decision: NO DiscountStrategy layer here. The mechanisms do not
// share inputs (DB snapshot + history, lifetime spend + settings,
// staff bps, step config) and two callers are client components that
// need this function pure and synchronous — a strategy interface
// would either re-wrap caller-computed scalars (ceremony) or drag
// DB/settings access into the pipeline. Revisit only if a third
// order-level discount mechanism ever needs to stack with coupon+tier.
// WARNING: src/catalog/pricing.ts (calculatePricing) is a DEAD
// parallel pipeline with different tax semantics (tax after shipping,
// percent not bps) — zero importers; do not wire it up.

import { Money } from "../lib/money";

export type PricingInput = {
  /** Item subtotal in poisha, after per-item discounts. */
  itemsSubtotalPoisha: number;
  couponDiscountPoisha: number;
  shippingPoisha: number;
  codFeePoisha: number;
  /** Tax/VAT in basis points (e.g. 500 = 5%). 0 = no tax. */
  taxBps: number;
  /**
   * Membership-tier merchandise discount (ADV-18), in the same
   * discount stage as the coupon: it reduces the taxable base
   * alongside (and after) the coupon. Defaults to 0 — existing
   * callers are unaffected. The breakdown reports it separately so
   * surfaces that show the coupon alone keep their meaning.
   */
  tierDiscountPoisha?: number;
  /**
   * Loyalty points redemption (programme Phase 1): a merchandise
   * discount in the same stage as coupon/tier, sized by the caller
   * (src/checkout/programme-allocation.sizeLoyaltyRedemption) against
   * the post-coupon/tier base and re-validated under a customer row
   * lock inside the order-create transaction, where the REDEEM ledger
   * entry is written. It never discounts shipping/COD/tax. Defaults
   * to 0 — existing callers are unaffected.
   */
  loyaltyDiscountPoisha?: number;
  /**
   * Gift-card amount applied to this order (ADV-18): a stored-value
   * tender applied AFTER tax, reducing the amount due — never below
   * 0. Defaults to 0.
   */
  giftCardAppliedPoisha?: number;
  /**
   * Store credit applied to this order (CRM W7): the customer's own
   * balance (src/customers/store-credit.ts), a stored-value tender
   * at the SAME post-tax stage as the gift card, applied after it
   * and capped at what remains due — never below 0, never covering
   * the rental deposit/print fee added after this stage. Defaults
   * to 0 — existing callers are unaffected.
   */
  storeCreditAppliedPoisha?: number;
  /**
   * Rental security deposit (ADV-23 vertical 3): a REFUNDABLE
   * charge added to the amount due when the order carries a rental
   * (src/rental — the amount is computed by prepareRentalBooking
   * from rental.config + the rental line's price and frozen on the
   * RentalBooking row). It is added AFTER the gift-card stage on
   * purpose: a gift card is store credit for purchases and can
   * never cover a deposit the merchant must be able to hand back
   * in cash. The breakdown reports it as its own line
   * (ভাড়ার জামানত / Rental deposit). Defaults to 0 — every
   * non-rental caller is unaffected.
   */
  rentalDepositPoisha?: number;
  /**
   * Print-on-demand print fee (ADV-23 vertical 5): the per-item
   * fee from pod.config × the POD line's quantity, computed by
   * preparePodCustomisation (src/pod) and frozen on the order's
   * create-time note. It joins the pipeline at the SAME stage as
   * the rental deposit — after the gift-card stage, as its own
   * breakdown line (প্রিন্ট ফি / Print fee), included in the grand
   * total — so every surface decomposes the two add-on charges
   * identically. Defaults to 0 — every non-POD caller is
   * unaffected.
   */
  printFeePoisha?: number;
};

export type PricingBreakdown = {
  subtotalPoisha: number;
  couponDiscountPoisha: number;
  tierDiscountPoisha: number;
  loyaltyDiscountPoisha: number;
  shippingPoisha: number;
  codFeePoisha: number;
  taxPoisha: number;
  giftCardAppliedPoisha: number;
  /** Store-credit tender line (CRM W7) — 0 when none applied. */
  storeCreditAppliedPoisha: number;
  /** Rental security deposit line (ADV-23) — 0 for non-rental
   *  orders; see PricingInput.rentalDepositPoisha. */
  rentalDepositPoisha: number;
  /** Print-on-demand print fee line (ADV-23 vertical 5) — 0 for
   *  non-POD orders; see PricingInput.printFeePoisha. */
  printFeePoisha: number;
  grandTotalPoisha: number;
};

export function computePricing(input: PricingInput): PricingBreakdown {
  const zero = Money.zero();
  const subtotal = Money.fromPoisha(input.itemsSubtotalPoisha);
  // Boundary clamps (audit F2b): every legitimate caller passes
  // in-range values (discounts come from calculateDiscount, which
  // caps at the subtotal; shipping/COD come from the shipping
  // engine; taxBps is 0 or a configured rate), so these clamps are
  // byte-identical for them — they exist so an out-of-range scalar
  // from any future caller can never INFLATE the taxable base (a
  // negative coupon), discount more than the merchandise is worth
  // (coupon > subtotal, also capped in the reported breakdown), or
  // tax above 100% (taxBps outside [0, 10000]).
  const couponDiscount = Money.fromPoisha(Math.max(0, input.couponDiscountPoisha)).min(
    subtotal.max(zero),
  );
  const shipping = Money.fromPoisha(Math.max(0, input.shippingPoisha));
  const codFee = Money.fromPoisha(Math.max(0, input.codFeePoisha));
  const taxBps = Math.min(10000, Math.max(0, input.taxBps));
  // Tier discount clamps to the post-coupon remainder and never below 0.
  const tierDiscount = subtotal
    .subtract(couponDiscount)
    .max(zero)
    .min(Money.fromPoisha(Math.max(0, input.tierDiscountPoisha ?? 0)));
  // Loyalty redemption clamps to the post-coupon/tier remainder.
  const loyaltyDiscount = subtotal
    .subtract(couponDiscount)
    .subtract(tierDiscount)
    .max(zero)
    .min(Money.fromPoisha(Math.max(0, input.loyaltyDiscountPoisha ?? 0)));
  const taxable = subtotal
    .subtract(couponDiscount)
    .subtract(tierDiscount)
    .subtract(loyaltyDiscount)
    .max(zero);
  // Integer-only tax: basis points keep this exact without floats
  // (percentBps half-up is the legacy Math.round(x * bps / 10000)).
  const tax = taxable.percentBps(taxBps);
  const preGiftCardTotal = taxable.add(shipping).add(codFee).add(tax);
  const giftCardApplied = preGiftCardTotal.min(
    Money.fromPoisha(Math.max(0, input.giftCardAppliedPoisha ?? 0)),
  );
  // CRM W7 store credit: caps at what is still due after the gift
  // card, so the two tenders together can never exceed the total.
  const storeCreditApplied = preGiftCardTotal
    .subtract(giftCardApplied)
    .min(Money.fromPoisha(Math.max(0, input.storeCreditAppliedPoisha ?? 0)));
  // ADV-23 rental deposit: added after the gift-card stage (the
  // gift-card cap above is computed WITHOUT it, so store credit can
  // never absorb the refundable deposit) and included in the grand
  // total the customer actually pays.
  const rentalDeposit = Money.fromPoisha(Math.max(0, input.rentalDepositPoisha ?? 0));
  // ADV-23 vertical 5 print fee: same stage as the deposit (after
  // the gift-card cap, which is computed without it) and included
  // in the grand total the customer actually pays.
  const printFee = Money.fromPoisha(Math.max(0, input.printFeePoisha ?? 0));
  const grandTotal = preGiftCardTotal.subtract(giftCardApplied).subtract(storeCreditApplied).add(rentalDeposit).add(printFee);
  return {
    subtotalPoisha: subtotal.toPoisha(),
    couponDiscountPoisha: couponDiscount.toPoisha(),
    tierDiscountPoisha: tierDiscount.toPoisha(),
    loyaltyDiscountPoisha: loyaltyDiscount.toPoisha(),
    shippingPoisha: shipping.toPoisha(),
    codFeePoisha: codFee.toPoisha(),
    taxPoisha: tax.toPoisha(),
    giftCardAppliedPoisha: giftCardApplied.toPoisha(),
    storeCreditAppliedPoisha: storeCreditApplied.toPoisha(),
    rentalDepositPoisha: rentalDeposit.toPoisha(),
    printFeePoisha: printFee.toPoisha(),
    grandTotalPoisha: grandTotal.toPoisha(),
  };
}

/** Display helper: poisha -> "৳1,234.00". Formatting only, never storage. */
export function formatBdt(poisha: number): string {
  return `৳${(poisha / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
