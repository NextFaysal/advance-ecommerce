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
