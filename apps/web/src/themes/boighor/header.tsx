"use client";

/**
 * Boighor Header (doc 27 T-C) — ThemeHeaderProps.
 *
 * FOUR tiers, books-catalogue layout:
 * - Tier 1 (blue utility bar): a left text slot and right links.
 *   The header props carry NO store phone (no public setting
 *   exposes one to the shell — SiteHeader hardcodes its own
 *   Aurora display string, which is not a data source), so the
 *   left slot carries our own generic delivery line instead of a
 *   number. Nothing is invented: the moment a public number prop
 *   exists on ThemeHeaderProps, this slot is where it goes. Right
 *   side: real links — Track Order (/track), Sign In (/account).
 * - Tier 2 (white): brand left; a very wide ROUNDED search in the
 *   centre (plain GET form to /search?q=, the platform contract)
 *   with a solid blue search button; account + cart buttons right.
 * - Tier 3 (white, hairline borders): the category row — roots
 *   from the `categories` prop, each linking /shop?category=<slug>,
 *   plus the CMS header menu links.
 * - Tier 4 (pale-blue facet row): quick links only — "সব বই"
 *   (/shop), sort shortcuts using ShopBrowser's real sort values
 *   (/shop?sort=newest, /shop?sort=price-asc, /shop?sort=rating)
 *   and the first categories again as quick jumps. PLAIN LINKS
 *   ONLY: no dropdown chrome that does not open. Gated by the
 *   package's `showFacetRow` merchant option.
 *
 * Behaviour: the cart button OPENS the package's cart drawer
 * (cart-drawer-events), like Bazaar's; /cart still exists for
 * deep links. Counts mirror SiteHeader's data path exactly: guest
 * cart from localStorage (@/cart/persistence + @/cart/types),
 * wishlist from @/catalog/wishlist, refreshed on storage/focus
 * and on the cart's CART_UPDATED_EVENT. SSR renders no badges
 * (values load after mount), avoiding hydration mismatch.
 *
 * Doc 33 R2 (mobile-first): only tier 2 sticks below lg. The root
 * is now a fragment, so tier 1 scrolls away above the stuck tier
 * and tiers 3/4 scroll away beneath it (the shell div is the
 * sticky tier's containing block). Collapse order per doc 33 §4:
 * tier 4 hides on phone entirely (its destinations live on in the
 * menu drawer's menu/categories and the shop page's own sort
 * controls) → tier 1 scrolls away → tier 3 unsticks → tier 2
 * sticks. Tier 2 carries the shared MobileMenuDrawer (hamburger
 * first in the row, switcher in the drawer's footer), and its
 * phone padding/search heights are tightened so the stuck tier
 * measures the 112px budget (py-2 + 44px brand/actions row + 44px
 * search row). Desktop (lg+) geometry — py-3, the 48px search,
 * the 40px submit — is unchanged.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { WISHLIST_CHANGE_EVENT, getWishlistIds, syncWishlistWithServer } from "@/catalog/wishlist";
import { GUEST_CART_KEY, loadGuestCart } from "@/cart/persistence";
import { cartItemCount } from "@/cart/types";
import { CART_UPDATED_EVENT } from "@/cart/components/AddToCartButton";
import { Icon } from "@/components/ui/icon";
import { DEFAULT_HEADER_MENU } from "@/cms/site-content-types";
import { useThemeView } from "../theme-view";
import { openCartDrawer } from "../cart-drawer-events";
import { BOIGHOR_COLORS } from "./tokens";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick, localePath } from "@/i18n/locale";
import { BOIGHOR_STRINGS, pickLocalized } from "./strings";
import { MobileMenuDrawer } from "@/storefront-ux/components/MobileMenuDrawer";
import type { ThemeHeaderProps } from "../slots";
import { BrandLogo } from "../identity";

function BlueBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white shadow-sm">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default function BoighorHeader({
  brandName: brandNameProp,
  logoUrl,
  cartCount,
  categories,
  headerMenu,
  stripStartItems,
}: ThemeHeaderProps) {
  const themeView = useThemeView();
  const showFacetRow = themeView.options.showFacetRow !== false;

  const { locale } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, BOIGHOR_STRINGS);
  const [localCartCount, setLocalCartCount] = useState(0);
  const [wishlistCount, setWishlistCount] = useState(0);

  // Guest-cart + wishlist counts — SiteHeader's exact data path.
  useEffect(() => {
    // Logged-in customers: reconcile the local wishlist with the
    // server copy; a changed list fires WISHLIST_CHANGE_EVENT, which
    // refresh() below already listens to. Guests: a cheap 401.
    void syncWishlistWithServer();
    function refresh() {
      const cart = loadGuestCart();
      setLocalCartCount(cart ? cartItemCount(cart) : 0);
      setWishlistCount(getWishlistIds().length);
    }
    refresh();
    const onStorage = (e: StorageEvent) => {
      if (e.key === GUEST_CART_KEY || e.key === null) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    window.addEventListener(CART_UPDATED_EVENT, refresh);
    window.addEventListener(WISHLIST_CHANGE_EVENT, refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CART_UPDATED_EVENT, refresh);
      window.removeEventListener(WISHLIST_CHANGE_EVENT, refresh);
    };
  }, []);

  const effectiveCartCount = cartCount ?? localCartCount;
  const menu = headerMenu && headerMenu.length > 0 ? headerMenu : DEFAULT_HEADER_MENU;
  const cats = categories ?? [];
  const facetCats = cats.slice(0, 5);

  return (
    <>
      {/* Tier 1 — blue utility bar: generic line left (no public
          phone prop exists — see header comment), real links
          right. Scrolls away on phone (doc 33 R2). */}
      <div
        className="text-white"
        style={{ backgroundColor: BOIGHOR_COLORS.utilityBlue }}
      >
        <div className="mx-auto flex max-w-[1440px] flex-nowrap items-center gap-x-4 gap-y-0.5 px-4 py-1.5 text-[13px] sm:px-6 lg:flex-wrap">
          <p className="flex min-w-0 flex-1 items-center gap-1.5 font-medium lg:flex-none">
            <Icon name="truck" size={15} />
            <span className="truncate">{s.deliveryLine}</span>
          </p>
          <nav aria-label={s.quickLinksAria} className="ml-auto flex shrink-0 items-center gap-1">
            <Link
              href="/track"
              className="inline-flex min-h-[40px] items-center rounded px-2 py-1 font-medium text-white/90 transition hover:bg-white/10 hover:text-white"
            >
              {s.trackOrder}
            </Link>
            <span aria-hidden="true" className="h-4 w-px bg-white/25" />
            <Link
              href="/account"
              className="inline-flex min-h-[40px] items-center rounded px-2 py-1 font-medium text-white/90 transition hover:bg-white/10 hover:text-white"
            >
              {s.signIn}
            </Link>
          </nav>
        </div>
      </div>

      {/* Tier 2 — white: brand, very wide rounded search, actions.
          THE sticky tier (doc 33 §3.3) — the only tier carrying
          `sticky` below lg. */}
      <header className="sticky top-0 z-40 bg-card shadow-card">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6 lg:flex-nowrap lg:py-3">
          <MobileMenuDrawer
            brandName={brandName}
            headerMenu={headerMenu}
            stripStartItems={stripStartItems}
            categories={categories}
            triggerClassName="shrink-0 text-primary hover:bg-primary/10"
            footer={<LanguageSwitcher />}
          />
          <Link
            href={localePath(locale, "/")}
            className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none lg:shrink-0"
            aria-label={brandName}
          >
            <BrandLogo
              brandName={brandName}
              logoUrl={logoUrl}
              monogramClassName="brand-gradient flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-lg font-bold text-white shadow-sm"
              nameClassName="min-w-0 truncate text-lg font-bold leading-tight text-text-main"
            />
          </Link>

          {/* Search — GET form to /search, SiteHeader's contract. */}
          <form
            action="/search"
            role="search"
            className="order-3 w-full lg:order-2 lg:w-auto lg:flex-1"
          >
            <div className="relative">
              <input
                type="search"
                name="q"
                placeholder={s.searchPlaceholder}
                aria-label={s.searchAria}
                className="h-11 w-full rounded-full border border-input bg-card pl-5 pr-14 text-sm text-text-main shadow-sm transition placeholder:text-text-subtle focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30 lg:h-12"
              />
              <button
                type="submit"
                aria-label={s.searchButtonAria}
                className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-full bg-primary text-white transition hover:opacity-90 lg:right-1 lg:top-1 lg:h-10 lg:w-10"
              >
                <Icon name="search" size={18} />
              </button>
            </div>
          </form>

          {/* Actions — on phone (<lg) the cluster shrinks to
              icon-only 44px wishlist + cart buttons: the language
              switcher and the labelled account column are hidden
              (both live in the MobileMenuDrawer — switcher in its
              footer, account/track links in its body), so the
              stuck tier stays inside the 112px budget. At lg the
              switcher + full labelled columns render exactly as
              before. */}
          <div className="order-2 ml-auto flex shrink-0 items-start gap-1 sm:gap-2 lg:order-3 lg:ml-0">
            <LanguageSwitcher className="mr-1 hidden self-center lg:inline-flex" />
            {/* Dark/light toggle — always visible (44px) on phone
                and desktop, beside the language switcher. */}
            <ThemeToggle className="shrink-0 self-center" />
            <Link
              href="/account"
              className="relative hidden min-w-[52px] flex-col items-center gap-0.5 rounded-lg px-1.5 py-1 text-text-muted transition hover:text-primary lg:flex"
            >
              <Icon name="user" size={23} />
              <span className="text-[11px] font-medium leading-none">{s.account}</span>
            </Link>
            <Link
              href="/wishlist"
              className="relative hidden h-11 w-11 items-center justify-center lg:flex rounded-lg text-text-muted transition hover:text-primary lg:h-auto lg:w-auto lg:min-w-[52px] lg:flex-col lg:gap-0.5 lg:px-1.5 lg:py-1"
            >
              <span className="relative">
                <Icon name="heart" size={23} />
                <BlueBadge count={wishlistCount} />
              </span>
              <span className="hidden text-[11px] font-medium leading-none lg:block">{s.wishlist}</span>
            </Link>
            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={effectiveCartCount > 0 ? interpolate(s.cartAriaCount, { count: effectiveCartCount }) : s.cartAria}
              className="relative flex h-11 w-11 items-center justify-center rounded-lg text-text-muted transition hover:text-primary lg:h-auto lg:w-auto lg:min-w-[52px] lg:flex-col lg:gap-0.5 lg:px-1.5 lg:py-1"
            >
              <span className="relative">
                <Icon name="cart" size={23} />
                <BlueBadge count={effectiveCartCount} />
              </span>
              <span className="hidden text-[11px] font-medium leading-none lg:block">{s.cart}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Tier 3 — category row (real categories + CMS menu).
          Scrolls away beneath the stuck tier 2 on phone. */}
      <nav aria-label={s.categoriesAria} className="border-t border-border bg-card">
        <div className="scrollbar-none mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4 sm:px-6">
          <Link
            href="/shop"
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-3 text-sm font-bold text-primary transition hover:bg-muted lg:py-2.5"
          >
            <Icon name="grid" size={16} />
            {s.allCategories}
          </Link>
          {(stripStartItems ?? []).map((item) => {
            const external = /^https?:\/\//.test(item.href);
            return (
              <Link
                key={item.id}
                href={item.href}
                {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                className="shrink-0 whitespace-nowrap px-3 py-3 text-sm font-bold text-text-main transition hover:bg-muted hover:text-primary lg:py-2.5"
              >
                {locale === "bn" ? item.labelBn : item.labelEn || item.labelBn}
              </Link>
            );
          })}
          {cats.map((c) => (
            <Link
              key={c.slug}
              href={`/shop?category=${c.slug}`}
              className="shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium text-text-muted transition hover:bg-muted hover:text-primary lg:py-2.5"
            >
              {c.name[locale] || c.name.bn}
            </Link>
          ))}
          <span aria-hidden="true" className="mx-1 hidden h-5 w-px shrink-0 bg-border md:block" />
          {menu.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className="hidden shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium text-text-muted transition hover:bg-muted hover:text-primary md:block lg:py-2.5"
            >
              {locale === "bn" ? item.labelBn : item.labelEn || item.labelBn}
            </Link>
          ))}
        </div>
      </nav>

      {/* Tier 4 — pale-blue facet row: PLAIN quick links only
          (real /shop hrefs; sort values are ShopBrowser's own URL
          contract). No dropdown chrome — every element here is a
          working link. Gated by the showFacetRow option, and
          hidden below lg (doc 33 §4: it is the first tier to
          collapse on phone). */}
      {showFacetRow ? (
        <nav
          aria-label={s.quickFiltersAria}
          className="hidden border-t border-border lg:block"
          style={{ backgroundColor: BOIGHOR_COLORS.paleBlue }}
        >
          <div className="scrollbar-none mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4 py-1.5 sm:px-6">
            <span className="shrink-0 pr-1 text-[13px] font-bold text-text-main">
              {s.quickView}
            </span>
            <Link
              href="/shop"
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium text-primary transition hover:bg-white"
            >
              {s.allProducts}
            </Link>
            <Link
              href="/shop?sort=newest"
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium text-primary transition hover:bg-white"
            >
              {s.newestArrivals}
            </Link>
            <Link
              href="/shop?sort=price-asc"
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium text-primary transition hover:bg-white"
            >
              {s.lowestPriceFirst}
            </Link>
            <Link
              href="/shop?sort=rating"
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium text-primary transition hover:bg-white"
            >
              {s.highestRated}
            </Link>
            {facetCats.length > 0 ? (
              <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-primary/20" />
            ) : null}
            {facetCats.map((c) => (
              <Link
                key={c.slug}
                href={`/shop?category=${c.slug}`}
                className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium text-text-muted transition hover:bg-white hover:text-primary"
              >
                {c.name[locale] || c.name.bn}
              </Link>
            ))}
          </div>
        </nav>
      ) : null}
    </>
  );
}
