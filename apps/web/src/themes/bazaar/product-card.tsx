"use client";

/**
 * Bazaar ProductCard (doc 24 wave T2 / doc 25 wave S4a) —
 * ThemeProductCardProps { product }.
 *
 * Grocery-card anatomy: white card, thin border, small radius,
 * SQUARE image, left-aligned title (2-line clamp), bold orange
 * price with a grey strikethrough compare-at, and a full-width
 * white/orange-outline Add To Cart with a cart icon. No star-rating
 * row (the reference listing card has none). Adding to the cart
 * opens this package's cart drawer (cart-drawer-events) — the
 * reference behaviour; /cart remains for deep links.
 *
 * Cart wiring is NOT re-implemented: the button calls the same
 * addItemToGuestCart() the platform's AddToCartButton uses (same
 * guest-cart contract, same CART_UPDATED_EVENT), then dispatches
 * the drawer-open event only when units were actually added.
 *
 * Badge honesty — badges come ONLY from signals PublicProduct
 * really carries:
 * - RIGHT, green saving badge "সাশ্রয় ৳X" (Bundle C): the SAVE
 *   AMOUNT (compareAtPoisha − minimum variant price, both already
 *   on the card's data) via the package's existing `saveAmount`
 *   string — the ghorerbazar-style money-off pill, in the same
 *   badge slot/style the percentage badge used. Rendered only
 *   when a real compare-at discount exists.
 * - LEFT flag badge: the product-TYPE label (PRODUCT_TYPE_BADGE_LABEL)
 *   when the product is non-SIMPLE — the same signal Aurora badges.
 *   PublicProduct exposes NO bestseller / new-arrival / flash flag,
 *   so this card never prints "Best Selling" or "New Arrival":
 *   there is no honest source for those labels in the data.
 * - Out of stock: Aurora's "স্টক শেষ" chip + disabled button.
 *
 * Price-on-request products show Aurora's contact label and no
 * add-to-cart (same gate as Aurora's card).
 *
 * `BazaarProductCardHorizontal` is the Top Selling rail variant
 * (doc 24 T2: packshot left ~40%, details right, same price/badge/
 * add-to-cart anatomy). It is composition-internal to this package
 * (S4b's home sections import it directly) and deliberately NOT
 * part of the ProductCard slot contract.
 *
 * Doc 33 R6 (mobile-first floors): add button 44px on phone (the
 * 40px desktop geometry returns at lg), brand meta 11→12px,
 * compare-at price ≥14px on phone. Badges stay 11px by design.
 *
 * Bundle C (responsive rebuild): the add button is ONE LINE at
 * every width — measured in Hind Siliguri 700, the longest label
 * "কার্টে যোগ করুন" is ~102px at text-sm and ~87px at 12px, while
 * a 320px-viewport 2-col card leaves only a ~112px-wide button.
 * So below xs the button runs text-xs with the cart icon hidden
 * (label alone ≈103px incl. padding — fits), and from xs up the
 * icon + text-sm geometry returns (≈148px in a ~162px button).
 * "যোগ হয়েছে ✓" (~84px at text-sm) and "Add To Cart" fit the
 * same envelope. With the label on one line and the footer at
 * mt-auto, every card in a row keeps the same height.
 */
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { focalObjectPosition, variantImageLoader } from "@/storefront-ux/components/StoreImage";
import { formatBdt } from "@advance-ecommerce/validators";
import { useDigitText } from "@/components/ui/numerals";
import { Icon } from "@/components/ui/icon";
import type { PublicProduct } from "@/catalog/types";
import { minVariantPricePoisha } from "@/catalog/types";
import {
  PRODUCT_TYPE_BADGE_LABEL,
  productTypeOf,
  type PublicProductWithTypeFields,
} from "@/catalog/product-type-contract";
import { addItemToGuestCart } from "@/cart/components/AddToCartButton";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, localePath } from "@/i18n/locale";
import { useThemeView } from "../theme-view";
import { BAZAAR_STRINGS } from "./strings";
import { openCartDrawer } from "../cart-drawer-events";
import type { ThemeProductCardProps } from "../slots";

/** The display values both card variants share (Aurora's derivations). */
function useCardData(product: PublicProduct) {
  const price = minVariantPricePoisha(product);
  const inStock = product.variants.some((v) => v.isActive && v.inStock);
  const defaultVariant =
    product.variants.find((v) => v.isActive && v.inStock) ??
    product.variants.find((v) => v.isActive) ??
    null;
  const compareAt = defaultVariant?.compareAtPoisha ?? null;
  const discountPct =
    compareAt !== null && compareAt > price && price > 0
      ? Math.round(((compareAt - price) / compareAt) * 100)
      : 0;
  // Money actually saved, derived from the SAME two props the
  // percentage already uses — no new data flow (Bundle C).
  const savePoisha = compareAt !== null && compareAt > price ? compareAt - price : 0;
  const imageUrl = product.images[0]?.url ?? defaultVariant?.imageUrl ?? null;
  // Focal point (media wave M1): only when the displayed image IS
  // the product's first image — the variant fallback is a different
  // picture and keeps the default centre crop.
  const focalPosition = focalObjectPosition(
    product.images[0] && imageUrl === product.images[0].url ? product.images[0] : null,
  );
  // Rendition variants (media wave M2): same first-image guard as
  // the focal point — when the displayed image carries library
  // renditions, next/image serves those files directly.
  const imageLoader = imageUrl
    ? variantImageLoader(
        product.images[0] && imageUrl === product.images[0].url ? product.images[0].variants : null,
        imageUrl,
      )
    : undefined;
  const cardType = productTypeOf(product as PublicProductWithTypeFields);
  const typeBadgeLabel =
    cardType !== "SIMPLE" ? PRODUCT_TYPE_BADGE_LABEL[cardType] : null;
  return {
    price,
    inStock,
    defaultVariant,
    compareAt,
    discountPct,
    savePoisha,
    imageUrl,
    focalPosition,
    imageLoader,
    typeBadgeLabel,
    priceOnRequest: product.priceOnRequest,
  };
}

type CardData = ReturnType<typeof useCardData>;

function SavingBadge({ amount, digits }: { amount: number; digits: (t: string) => string }) {
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  return (
    <span
      className="rounded-sm bg-success-strong px-1.5 py-0.5 text-[11px] font-bold text-white shadow-sm"
    >
      {digits(interpolate(s.saveAmount, { amount: formatBdt(amount) }))}
    </span>
  );
}

function TypeFlag({ label }: { label: string }) {
  return (
    <span className="rounded-sm bg-primary-strong px-1.5 py-0.5 text-[11px] font-bold text-primary-foreground shadow-sm">
      {label}
    </span>
  );
}

function BagPlaceholder() {
  return (
    <svg
      width="44"
      height="44"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 8h14l-1.2 12.1a1.5 1.5 0 0 1-1.5 1.4H7.7a1.5 1.5 0 0 1-1.5-1.4L5 8Z" />
      <path d="M8.5 10.5V6.8a3.5 3.5 0 0 1 7 0v3.7" />
    </svg>
  );
}

/**
 * The outline add-to-cart button shared by both variants. Calls the
 * platform's addItemToGuestCart (AddToCartButton's own helper) and
 * opens the drawer on a successful add.
 */
function BazaarAddButton({
  product,
  data,
  className = "",
}: {
  product: PublicProduct;
  data: CardData;
  className?: string;
}) {
  const [justAdded, setJustAdded] = useState(false);
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  const { defaultVariant, inStock } = data;
  if (!defaultVariant || data.priceOnRequest) return null;

  function handleAdd() {
    if (!defaultVariant) return;
    const result = addItemToGuestCart({
      productId: product.id,
      productTitleBn: product.title.bn,
      productTitleEn: product.title.en,
      variant: {
        variantId: defaultVariant.id,
        sku: defaultVariant.sku,
        unitPricePoisha: defaultVariant.pricePoisha,
        compareAtPoisha: defaultVariant.compareAtPoisha,
        stock: defaultVariant.inStock ? Number.MAX_SAFE_INTEGER : 0,
        imageUrl: defaultVariant.imageUrl ?? product.images[0]?.url ?? null,
      },
      quantity: 1,
    });
    if (result.addedQuantity <= 0) return;
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 2000);
    openCartDrawer();
  }

  return (
    <button
      type="button"
      onClick={handleAdd}
      disabled={!inStock}
      aria-live="polite"
      className={`flex min-h-[44px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 py-2 text-xs font-bold leading-tight transition active:scale-[0.98] xs:gap-1.5 xs:px-3 xs:text-sm ${
        inStock
          ? "border-primary-strong bg-card text-primary-strong hover:bg-primary-strong hover:text-primary-foreground"
          : "cursor-not-allowed border-border bg-muted text-text-subtle"
      } ${className}`}
    >
      {/* Icon returns at xs, where the button is wide enough for
          icon + the full bn/en label on one line (see header note). */}
      <Icon name="cart" size={16} className="hidden shrink-0 xs:block" />
      <span className="whitespace-nowrap">
        {!inStock ? s.outOfStock : justAdded ? s.addedToCart : s.addToCartButton}
      </span>
    </button>
  );
}

function PriceRow({ data, digits }: { data: CardData; digits: (t: string) => string }) {
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  if (data.priceOnRequest) {
    return (
      <p className="text-[15px] font-extrabold text-primary-strong">{s.priceOnRequest}</p>
    );
  }
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-[17px] font-extrabold tabular-nums text-primary-strong">
        {digits(formatBdt(data.price))}
      </span>
      {data.compareAt !== null && data.compareAt > data.price ? (
        <span className="text-sm tabular-nums text-text-subtle line-through lg:text-[13px]">
          {digits(formatBdt(data.compareAt))}
        </span>
      ) : null}
    </p>
  );
}

/** Standard (vertical) card — the ProductCard slot implementation. */
export function BazaarProductCard({ product }: ThemeProductCardProps) {
  const digits = useDigitText();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  // cardStyle is consumed here as S4a's branch point: "classic" is
  // the only style this wave ships (single declared choice); S4b
  // variants will branch on this value.
  const themeView = useThemeView();
  void themeView.options.cardStyle;
  const data = useCardData(product);

  return (
    <article className="group relative flex h-full min-w-0 flex-col overflow-hidden rounded-md border border-border bg-card shadow-card transition duration-200 hover:shadow-lift">
      <Link href={localePath(locale, `/product/${product.slug}`)} className="block min-w-0">
        <div className="relative aspect-square overflow-hidden bg-surface-2">
          {data.imageUrl ? (
            <Image
              src={data.imageUrl}
              loader={data.imageLoader}
              style={{ objectPosition: data.focalPosition }}
              alt={(locale === "en" ? product.images[0]?.altEn || product.images[0]?.altBn : product.images[0]?.altBn) ?? (product.title[locale] || product.title.bn)}
              fill
              sizes="(max-width: 768px) 50vw, (max-width: 1200px) 33vw, 25vw"
              loading="lazy"
              className={`object-cover transition duration-300 group-hover:scale-[1.04] ${data.inStock ? "" : "opacity-60 grayscale"}`}
            />
          ) : (
            <div
              className={`flex h-full w-full items-center justify-center bg-muted text-primary/40 ${data.inStock ? "" : "opacity-60 grayscale"}`}
            >
              <BagPlaceholder />
            </div>
          )}
          {data.typeBadgeLabel ? (
            <span className="absolute left-2 top-2 z-[5]">
              <TypeFlag label={data.typeBadgeLabel} />
            </span>
          ) : null}
          {data.discountPct > 0 && !data.priceOnRequest ? (
            <span className="absolute right-2 top-2 z-[5]">
              <SavingBadge amount={data.savePoisha} digits={digits} />
            </span>
          ) : null}
          {!data.inStock ? (
            <span className="absolute bottom-2 left-2 rounded-sm bg-text-main/85 px-2 py-0.5 text-[11px] font-semibold text-white">
              {s.outOfStock}
            </span>
          ) : null}
        </div>

        <div className="px-3 pt-3">
          {product.brandName ? (
            <p className="truncate text-xs font-semibold tracking-wide text-text-subtle">
              {product.brandName}
            </p>
          ) : null}
          <h3 className="line-clamp-2 min-h-[2.6em] break-words text-left text-sm font-semibold leading-snug text-text-main [overflow-wrap:anywhere]">
            {product.title[locale] || product.title.bn}
          </h3>
          <div className="mt-1.5">
            <PriceRow data={data} digits={digits} />
          </div>
        </div>
      </Link>

      <div className="mt-auto px-3 pb-3 pt-2.5">
        <BazaarAddButton product={product} data={data} />
      </div>
    </article>
  );
}

/**
 * Horizontal variant for the Top Selling rail (doc 24 T2): image
 * left (4:5 aspect box, ~38% wide — Bundle C), details right —
 * same badges, price anatomy and add-to-cart behaviour as the
 * standard card.
 */
export function BazaarProductCardHorizontal({
  product,
}: ThemeProductCardProps) {
  const digits = useDigitText();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  const data = useCardData(product);

  return (
    <article className="group relative flex h-full min-w-0 overflow-hidden rounded-md border border-border bg-card shadow-card transition duration-200 hover:shadow-lift">
      {/* Bundle C: the image box is aspect-driven (4:5, min
          7.5rem / max 10rem wide, top-aligned) instead of a pure
          40%-width full-height stretch — the old box forced
          portrait packshots into a ~120×170px crop. 4:5 keeps the
          product recognisable; the details column still sets the
          card height, so rail heights stay uniform. */}
      <Link
        href={localePath(locale, `/product/${product.slug}`)}
        className="relative block aspect-[4/5] w-[38%] min-w-[7.5rem] max-w-[10rem] shrink-0 self-start overflow-hidden bg-surface-2"
        aria-label={product.title[locale] || product.title.bn}
      >
        {data.imageUrl ? (
          <Image
            src={data.imageUrl}
            loader={data.imageLoader}
            style={{ objectPosition: data.focalPosition }}
            alt={(locale === "en" ? product.images[0]?.altEn || product.images[0]?.altBn : product.images[0]?.altBn) ?? (product.title[locale] || product.title.bn)}
            fill
            sizes="(max-width: 640px) 120px, 160px"
            loading="lazy"
            className={`object-cover transition duration-300 group-hover:scale-[1.04] ${data.inStock ? "" : "opacity-60 grayscale"}`}
          />
        ) : (
          <div
            className={`flex h-full w-full items-center justify-center bg-muted text-primary/40 ${data.inStock ? "" : "opacity-60 grayscale"}`}
          >
            <BagPlaceholder />
          </div>
        )}
      </Link>

      <div className="flex min-w-0 flex-1 flex-col px-3 py-3">
        <div className="flex items-start justify-between gap-2">
          {data.typeBadgeLabel ? (
            <TypeFlag label={data.typeBadgeLabel} />
          ) : (
            <span />
          )}
          {data.discountPct > 0 && !data.priceOnRequest ? (
            <SavingBadge amount={data.savePoisha} digits={digits} />
          ) : null}
        </div>
        <Link href={localePath(locale, `/product/${product.slug}`)} className="mt-1.5 block min-w-0">
          {product.brandName ? (
            <p className="truncate text-xs font-semibold tracking-wide text-text-subtle">
              {product.brandName}
            </p>
          ) : null}
          <h3 className="line-clamp-2 min-h-[2.6em] break-words text-left text-sm font-semibold leading-snug text-text-main [overflow-wrap:anywhere]">
            {product.title[locale] || product.title.bn}
          </h3>
          <div className="mt-1.5">
            <PriceRow data={data} digits={digits} />
          </div>
          {!data.inStock ? (
            <p className="mt-1 text-xs font-medium text-destructive">{s.outOfStock}</p>
          ) : null}
        </Link>
        <div className="mt-auto pt-2.5">
          <BazaarAddButton product={product} data={data} />
        </div>
      </div>
    </article>
  );
}

export default BazaarProductCard;
