// Cart types — Agent 4 (Checkout, Orders & CRM).
// Money is ALWAYS integer poisha. Never float. Prices come from the server;
// the client price is display-only and is re-validated server-side (see checkout/pricing.ts).
// Quantities (wave 59) may be fractional for grocery weighted variants
// only; all quantity math goes through src/lib/quantity (milli-units).
import { Money } from "../lib/money";
import { addQty } from "../lib/quantity";

export type CartItem = {
  variantId: string;
  productId: string;
  name: string;
  /** Bilingual display names (wave D1, 2026-12-29): snapshot of both
   *  product titles at add time so cart surfaces render the ACTIVE
   *  locale. Optional — carts stored before this wave have only the
   *  single `name` snapshot and keep showing it (see
   *  cartItemDisplayName). Display only; checkout payload unchanged. */
  nameBn?: string;
  nameEn?: string;
  /** Snapshot of the name/SKU at add time; server re-validates on checkout. */
  sku: string;
  /** Unit price in integer poisha. */
  unitPricePoisha: number;
  quantity: number;
  /** Stock available at last check; checkout re-checks live stock. */
  availableStock: number;
  imageUrl?: string;
};

export type Cart = {
  /** Guest cart id (cookie/device) or user id once logged in. */
  ownerKey: string;
  ownerType: "guest" | "user";
  items: CartItem[];
  couponCode?: string;
  updatedAt: string;
};

/**
 * Display name for a cart line in the active locale. Prefers the
 * bilingual snapshot, falls back across languages when one title was
 * never entered, and finally to the legacy single `name` snapshot
 * (pre-wave-D1 stored carts). Variant attribute values are merchant
 * data stored single-language in the DB, so they are not part of
 * this — callers render them as entered.
 */
export function cartItemDisplayName(
  item: Pick<CartItem, "name" | "nameBn" | "nameEn">,
  locale: "bn" | "en",
): string {
  if (locale === "en") return item.nameEn || item.nameBn || item.name;
  return item.nameBn || item.nameEn || item.name;
}

export function cartSubtotalPoisha(cart: Cart): number {
  // Money pilot P1: the sum runs through the Money value object;
  // timesQuantity IS the line-total rule (see src/lib/money header),
  // so the result is identical to summing lineTotalPoisha per line.
  return cart.items
    .reduce(
      (sum, item) => sum.add(Money.fromPoisha(item.unitPricePoisha).timesQuantity(item.quantity)),
      Money.zero(),
    )
    .toPoisha();
}

export function cartItemCount(cart: Cart): number {
  return cart.items.reduce((sum, item) => addQty(sum, item.quantity), 0);
}

/** Pure merge: guest cart into the user's cart. Same variant -> quantities add. */
export function mergeGuestIntoUserCart(guest: Cart, user: Cart): Cart {
  const byVariant = new Map<string, CartItem>();
  for (const item of user.items) byVariant.set(item.variantId, { ...item });
  for (const item of guest.items) {
    const existing = byVariant.get(item.variantId);
    if (existing) {
      byVariant.set(item.variantId, {
        ...existing,
        quantity: addQty(existing.quantity, item.quantity),
        // Keep the user's snapshot; price is re-validated server-side anyway.
        unitPricePoisha: existing.unitPricePoisha,
      });
    } else {
      byVariant.set(item.variantId, { ...item });
    }
  }
  return {
    ...user,
    ownerType: "user",
    items: [...byVariant.values()],
    updatedAt: new Date().toISOString(),
  };
}
