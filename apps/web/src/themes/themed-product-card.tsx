"use client";

/**
 * ThemedProductCard — the ProductCard slot's consumer wrapper
 * (doc 25 §1.4; wave S3b).
 *
 * A thin pass-through: reads the active package id ONCE from the
 * ThemeView context, resolves the package's card component through
 * the client card registry (per-slot Aurora fallback built in), and
 * renders it with the exact props the platform's card always took.
 * For Aurora the resolved component IS src/catalog/ProductCard, so
 * the rendered output is byte-identical to rendering it directly —
 * the wrapper adds one context read per card and nothing else.
 *
 * Consumers keep their own keys/layout wrappers; this component owns
 * no markup of its own.
 *
 * Phase 4 vendor presence: an OPTIONAL `soldBy` prop renders a
 * compact "Sold by <shop>" line under the card (linking to
 * /vendor-shop/[slug]). It is wrapper-level, NOT part of the slot
 * contract, so no theme card changes. Phase 7: catalog list
 * payloads carry `product.soldBy` when module.multi_vendor is ON
 * (attachSoldByToProducts), and the card falls back to it — an
 * explicit prop still wins. Absent both (flag OFF / house stock)
 * the output is byte-identical to before.
 */
import { useLocale } from "@/i18n/LocaleProvider";
import { SoldByStrip } from "@/vendors/SoldByStrip";
import type { SoldByVendor } from "@/vendors/public-presence";
import { getProductCardSlot } from "./client-card-registry";
import { useThemeView } from "./theme-view";
import type { ThemeProductCardProps } from "./slots";

export function ThemedProductCard(
  props: ThemeProductCardProps & { soldBy?: SoldByVendor | null },
) {
  const themeView = useThemeView();
  const { locale } = useLocale();
  const Card = getProductCardSlot(themeView.packageId);
  const { soldBy: soldByProp, ...cardProps } = props;
  const soldBy = soldByProp ?? props.product.soldBy ?? null;
  if (!soldBy) return <Card {...cardProps} />;
  return (
    <div className="min-w-0">
      <Card {...cardProps} />
      <SoldByStrip vendor={soldBy} locale={locale} compact />
    </div>
  );
}
