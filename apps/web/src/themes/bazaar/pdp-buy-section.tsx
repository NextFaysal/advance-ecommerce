"use client";

/**
 * Bazaar PDP buy section (doc 24 wave T5 / doc 25 wave S4b) — the
 * interactive heart of the Bazaar PDP: variant chips, the selected
 * variant's price row, the quantity stepper and the 2×2 action grid
 * (pdp-actions.tsx).
 *
 * PURCHASING PARITY (hard rule): the state machine mirrors
 * BuyBoxActions (src/cart/components/BuyBoxActions.tsx) line for
 * line in behaviour —
 * - variants come from its own BuyBoxVariant shape via props; the
 *   default selection is the first ACTIVE in-stock variant (else
 *   the first active one);
 * - quantity is milli-exact via @/lib/quantity (addQty/subQty),
 *   steps by the weighted step when the variant is a weighted one
 *   (weightedSteps), and is re-clamped to [step, stock] whenever
 *   the selection or stock cap changes;
 * - the ONLY cart write is addItemToGuestCart with the same
 *   AddToCartInput shape (allowFractional only for weighted
 *   variants), and its addedQuantity/capped semantics drive the
 *   same Bengali notices BuyBoxActions shows;
 * - BUY NOW = add, then router.push("/checkout") — and only when
 *   the add actually put something in the cart;
 * - the low-stock line uses the same threshold + copy.
 *
 * Presentation differences (the reason this component exists):
 * variant chips are rectangular with an orange selected state; the
 * price row re-computes from the SELECTED variant (big orange
 * price, grey strike, green "Save ৳X (N%)" pill — real compare-at
 * data only); ADD TO CART also opens the package's cart drawer on
 * success (the package's documented behaviour — the S4a product
 * card does the same); WhatsApp/Call buttons appear only when a
 * configured number is passed in (none exists in the platform
 * today, so they are omitted — see pdp-actions.tsx).
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { formatBdt } from "@advance-ecommerce/validators";
import { addQty, subQty, qtyToString, qtyToMilli } from "@/lib/quantity";
import { useDigitText } from "@/components/ui/numerals";
import { Icon } from "@/components/ui/icon";
import type { BuyBoxActionsProps } from "@/cart/components/BuyBoxActions";
import { addItemToGuestCart } from "@/cart/components/AddToCartButton";
import { openCartDrawer } from "../cart-drawer-events";
import { useLocale } from "@/i18n/LocaleProvider";
import { specKeyLabel } from "@/catalog/spec-labels";
import { interpolate, pick } from "@/i18n/locale";
import { BAZAAR_STRINGS } from "./strings";
import BazaarPdpActions from "./pdp-actions";

export interface BazaarPdpBuySectionProps extends BuyBoxActionsProps {
  /** Configured store WhatsApp number — none is exposed publicly
   *  today, so callers pass nothing and the button is omitted. */
  whatsappNumber?: string | null;
  /** Configured store hotline number — same as above. */
  callNumber?: string | null;
}

export default function BazaarPdpBuySection({
  productId,
  productTitleBn,
  productTitleEn,
  imageUrl,
  variants,
  ctaLabel,
  buyNowLabel,
  forceUnavailable = false,
  unavailableLabel,
  lowStockThreshold,
  weightedSteps,
  whatsappNumber,
  callNumber,
}: BazaarPdpBuySectionProps) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  const digits = useDigitText();
  const activeVariants = useMemo(() => variants.filter((v) => v.isActive), [variants]);
  const defaultVariant = useMemo(
    () => activeVariants.find((v) => v.inStock) ?? activeVariants[0] ?? null,
    [activeVariants],
  );
  const [selectedId, setSelectedId] = useState<string | null>(defaultVariant?.id ?? null);
  const selected = activeVariants.find((v) => v.id === selectedId) ?? defaultVariant;
  const stockCap = selected?.inStock ? Number.MAX_SAFE_INTEGER : 0;
  const outOfStock = forceUnavailable || !selected || stockCap <= 0;
  // Weighted variants step by their step quantity (600g piece =
  // 1.2 of a 500g pack, …); integer-stock variants step by 1.
  const stepInfo = selected ? weightedSteps?.[selected.id] : undefined;
  const qtyStep = stepInfo?.stepQuantity ?? 1;
  const qtyMin = qtyStep;
  const [quantity, setQuantity] = useState(qtyMin);
  const [notice, setNotice] = useState<string | null>(null);

  // Sync the default selection if the variant list changes.
  useEffect(() => {
    if (defaultVariant && (!selectedId || !activeVariants.some((v) => v.id === selectedId))) {
      setSelectedId(defaultVariant.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultVariant?.id]);

  // Keep the quantity inside [step, stock cap] for the selection.
  useEffect(() => {
    setQuantity((q) => {
      const cap = Math.max(qtyMin, stockCap);
      if (q < qtyMin) return qtyMin;
      if (q > cap) return cap;
      return q;
    });
    setNotice(null);
  }, [selectedId, stockCap, qtyMin]);

  if (!selected) return null;

  const lowStock =
    lowStockThreshold !== null &&
    lowStockThreshold !== undefined &&
    !forceUnavailable &&
    selected.lowStock;

  const attributeKeys = Array.from(
    new Set(activeVariants.flatMap((v) => Object.keys(v.attributes))),
  );

  // Selected-variant price row: real compare-at data only.
  const hasDiscount = selected.compareAtPoisha !== null && selected.compareAtPoisha > selected.pricePoisha;
  const savePoisha = hasDiscount ? selected.compareAtPoisha! - selected.pricePoisha : 0;
  const savePct = hasDiscount ? Math.round((savePoisha / selected.compareAtPoisha!) * 100) : 0;

  /** Same write path + result handling as BuyBoxActions. */
  function addSelected(): boolean {
    if (!selected || outOfStock) return false;
    const result = addItemToGuestCart({
      productId,
      productTitleBn,
      productTitleEn,
      variant: {
        variantId: selected.id,
        sku: selected.sku,
        unitPricePoisha: selected.pricePoisha,
        compareAtPoisha: selected.compareAtPoisha,
        stock: selected.inStock ? Number.MAX_SAFE_INTEGER : 0,
        imageUrl: selected.imageUrl ?? imageUrl ?? null,
      },
      quantity,
      allowFractional: stepInfo !== undefined,
    });
    if (result.addedQuantity <= 0) {
      setNotice(s.noticeOutOfStock);
      return false;
    }
    setNotice(result.capped ? s.noticeCapped : s.noticeAdded);
    return true;
  }

  return (
    <div>
      {/* Variant chips — rectangular, orange selected state */}
      {attributeKeys.length > 0 && activeVariants.length > 1 ? (
        <div className="space-y-2.5">
          {attributeKeys.map((key) => {
            const values = Array.from(
              new Set(activeVariants.map((v) => v.attributes[key]).filter(Boolean)),
            );
            return (
              /* Bundle D: stack label above chips on very small
                 screens (a long Bangla label in the 64px column left
                 the chips hanging beside/under it); the original
                 label-left row returns at sm+. */
              <div key={key} className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <span className="min-w-[64px] text-[13px] font-bold text-text-main">{specKeyLabel(key, locale)}:</span>
                {values.map((value) => {
                  const candidate = activeVariants.find((v) => v.attributes[key] === value);
                  if (!candidate) return null;
                  const isActive = candidate.id === selected.id;
                  const soldOut = !candidate.inStock;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setSelectedId(candidate.id)}
                      aria-pressed={isActive}
                      className={`min-h-[44px] rounded-md border px-3.5 text-sm font-semibold transition duration-200 active:scale-[0.97] ${
                        isActive
                          ? "border-primary-strong bg-primary/10 text-primary-strong ring-1 ring-primary-strong"
                          : "border-input bg-card text-text-main hover:border-primary/60"
                      } ${soldOut ? "opacity-55" : ""}`}
                    >
                      {value}
                      {soldOut ? s.soldOutSuffix : ""}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : activeVariants.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {activeVariants.map((v) => {
            const isActive = v.id === selected.id;
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => setSelectedId(v.id)}
                aria-pressed={isActive}
                className={`min-h-[44px] rounded-md border px-3.5 text-sm font-semibold transition duration-200 active:scale-[0.97] ${
                  isActive
                    ? "border-primary-strong bg-primary/10 text-primary-strong ring-1 ring-primary-strong"
                    : "border-input bg-card text-text-main hover:border-primary/60"
                } ${!v.inStock ? "opacity-55" : ""}`}
              >
                {v.sku}
                {!v.inStock ? s.soldOutSuffix : ""}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Price row — from the SELECTED variant */}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-display text-[28px] font-extrabold leading-none text-primary-strong sm:text-[32px]">
          {digits(formatBdt(selected.pricePoisha))}
        </span>
        {hasDiscount ? (
          <>
            <span className="text-base font-medium text-text-subtle line-through">
              {digits(formatBdt(selected.compareAtPoisha!))}
            </span>
            <span
              className="rounded-full bg-success-strong px-2.5 py-1 text-xs font-bold text-white"
            >
              {digits(interpolate(s.savePill, { amount: formatBdt(savePoisha), pct: savePct }))}
            </span>
          </>
        ) : null}
      </div>
      {lowStock ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-warning">
          <Icon name="alert" size={14} />
          {s.lowStockWarning}
        </p>
      ) : null}

      <hr className="my-5 border-border" />

      {/* Quantity */}
      <div>
        <span id="bazaar-qty-label" className="text-sm font-bold text-text-main">
          {s.quantityLabel}
        </span>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {/* h-[46px]: the stepper buttons stretch to the content
              box, so a 44px outer box left them 42px tall after the
              1px borders; 46px outer gives them a true 44px height. */}
          <div className="flex h-[46px] items-stretch overflow-hidden rounded-md border border-input bg-card">
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(qtyMin, subQty(q, qtyStep)))}
              disabled={outOfStock || quantity <= qtyMin}
              aria-label={s.qtyDecreaseAria}
              className="flex w-11 items-center justify-center text-text-main transition hover:bg-muted disabled:opacity-40"
            >
              <Icon name="minus" size={16} />
            </button>
            <span
              aria-live="polite"
              className="flex min-w-[52px] items-center justify-center border-x border-input px-2 text-[15px] font-bold tabular-nums text-text-main"
            >
              {digits(qtyToString(quantity))}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => addQty(q, qtyStep))}
              disabled={outOfStock || quantity >= Math.max(qtyMin, stockCap)}
              aria-label={s.qtyIncreaseAria}
              className="flex w-11 items-center justify-center text-text-main transition hover:bg-muted disabled:opacity-40"
            >
              <Icon name="plus" size={16} />
            </button>
          </div>
          {stepInfo ? (
            <p className="text-[13px] text-text-muted">
              {digits(
                interpolate(s.weightApprox, {
                  grams: Math.round((qtyToMilli(quantity) * stepInfo.packGrams) / 1000),
                  pack: stepInfo.packGrams,
                }),
              )}
            </p>
          ) : null}
        </div>
      </div>

      {/* 2×2 action grid — ADD TO CART also opens the drawer on
          success (package behaviour); BUY NOW navigates, exactly
          like BuyBoxActions. */}
      <div className="mt-5">
        <BazaarPdpActions
          onAdd={() => {
            if (addSelected()) openCartDrawer();
          }}
          onBuyNow={() => {
            if (addSelected()) router.push("/checkout");
          }}
          outOfStock={outOfStock}
          ctaLabel={ctaLabel}
          buyNowLabel={buyNowLabel}
          unavailableLabel={unavailableLabel}
          whatsappNumber={whatsappNumber}
          callNumber={callNumber}
          productTitleBn={productTitleBn}
        />
      </div>

      {notice ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm font-semibold text-success" role="status">
          <Icon name="check" size={15} />
          {notice}
        </p>
      ) : null}
    </div>
  );
}
