"use client";

/**
 * Bazaar PDP action grid (doc 24 wave T5 / doc 25 wave S4b) — the
 * reference PDP's 2×2 button grid, as a client component:
 *
 *   ADD TO CART      (solid primary orange)
 *   BUY NOW          (solid deep green — this package's nav green)
 *   Order On WhatsApp (solid WhatsApp green) — only with a number
 *   Call For Order    (solid navy)           — only with a number
 *
 * The grid is a pure presentation of callbacks owned by
 * pdp-buy-section.tsx (the variant/quantity state machine, which
 * performs the actual cart writes through the platform's
 * addItemToGuestCart — the same helper BuyBoxActions uses). This
 * component never touches the cart itself.
 *
 * WhatsApp / Call: the platform exposes NO public storefront
 * setting carrying a store WhatsApp or hotline number today (the
 * setup wizard's `general.store.phone` is not public, and
 * Meta's whatsapp_* keys are non-public API credentials — not a
 * dialable number). The buy section therefore receives no numbers
 * and these two buttons are OMITTED — never rendered with an
 * invented number. The props are the seam: pass a configured
 * number and the buttons light up with wa.me / tel: links, the
 * WhatsApp one carrying our own prefilled order text.
 */
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { BAZAAR_COLORS } from "./tokens";
import { BAZAAR_STRINGS } from "./strings";

export interface BazaarPdpActionsProps {
  /** Add the selected variant + quantity to the guest cart. */
  onAdd: () => void;
  /** Add, then navigate to /checkout (BuyBoxActions' semantics). */
  onBuyNow: () => void;
  /** Sold out / force-unavailable: both purchase buttons disable. */
  outOfStock: boolean;
  /** Label overrides (PREORDER products), mirroring BuyBoxActions. */
  ctaLabel?: string;
  buyNowLabel?: string;
  unavailableLabel?: string;
  /** Configured store WhatsApp number (international digits), or
   *  null/undefined = button omitted. */
  whatsappNumber?: string | null;
  /** Configured store hotline number, or null/undefined = omitted. */
  callNumber?: string | null;
  /** Prefill for the WhatsApp order text (our own wording). */
  productTitleBn: string;
}

/* Bundle D (responsive): min-h-12 (not fixed h-12) + relaxed leading
   and no uppercase/tracking on small screens, so long bn/en labels
   ("WhatsApp-এ অর্ডার করুন", "ORDER ON WHATSAPP", preorder CTAs) wrap
   to two lines and GROW the button instead of clipping inside a
   fixed 48px cell (~119px wide at 320px). Single-line labels keep
   the original h-12 look; uppercase/tracking return at sm+. */
const BTN =
  "flex min-h-12 items-center justify-center gap-2 rounded-md px-2 py-2 text-center text-[13px] font-bold leading-snug text-white shadow-sm transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:px-3 sm:text-sm sm:uppercase sm:tracking-wide";

export default function BazaarPdpActions({
  onAdd,
  onBuyNow,
  outOfStock,
  ctaLabel,
  buyNowLabel,
  unavailableLabel,
  whatsappNumber,
  callNumber,
  productTitleBn,
}: BazaarPdpActionsProps) {
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  const waDigits = whatsappNumber ? whatsappNumber.replace(/[^0-9]/g, "") : "";
  const waText = encodeURIComponent(
    interpolate(s.whatsappOrderText, { title: productTitleBn }),
  );

  return (
    <div className="grid grid-cols-2 gap-2.5">
      <button
        type="button"
        onClick={onAdd}
        disabled={outOfStock}
        className={`${BTN} bg-primary hover:opacity-90`}
      >
        <Icon name="cart" size={18} className="shrink-0" />
        {outOfStock ? (unavailableLabel ?? s.outOfStock) : (ctaLabel ?? s.addToCartButton)}
      </button>
      <button
        type="button"
        onClick={onBuyNow}
        disabled={outOfStock}
        className={`${BTN} hover:opacity-90`}
        style={{ backgroundColor: BAZAAR_COLORS.navGreen }}
      >
        {buyNowLabel ?? s.buyNowButton}
      </button>
      {waDigits ? (
        <a
          href={`https://wa.me/${waDigits}?text=${waText}`}
          target="_blank"
          rel="noopener noreferrer"
          className={`${BTN} hover:opacity-90`}
          style={{ backgroundColor: BAZAAR_COLORS.whatsappGreen }}
        >
          <Icon name="info" size={18} className="shrink-0" />
          {s.orderOnWhatsapp}
        </a>
      ) : null}
      {callNumber ? (
        <a
          href={`tel:${callNumber.replace(/[^0-9+]/g, "")}`}
          className={`${BTN} hover:opacity-90`}
          style={{ backgroundColor: BAZAAR_COLORS.callNavy }}
        >
          <Icon name="phone" size={18} className="shrink-0" />
          {s.callForOrder}
        </a>
      ) : null}
    </div>
  );
}
