"use client";

/**
 * Circuit Header (doc 27 T-D) — ThemeHeaderProps.
 *
 * Tech-store header in two tiers:
 * - Tier 1 (dark navy, our #10222E): brand left; a wide WHITE
 *   search in the centre (plain GET form to /search?q= — the same
 *   contract SiteHeader uses); on the right an Offers link (/shop),
 *   an Account link (/account) and ONE gradient CTA button
 *   (blue → cyan, via the package's --brand-gradient token) linking
 *   to /shop. Every link is real — "Offers" and the CTA both point
 *   at the shop because the platform has no separate offers route;
 *   no dead or invented destinations.
 * - Tier 2 (white): a single-row category bar — "সব ক্যাটাগরি"
 *   plus the root categories from the `categories` prop (each
 *   linking /shop?category=<slug>) and the header menu links —
 *   horizontally scrollable on mobile.
 *
 * Floating edge actions (right side, gated by the package's
 * `showFloatingActions` merchant option): a dark cart button that
 * opens this package's cart drawer (cart-drawer-events) and shows
 * the REAL guest-cart count, and a compare button linking to the
 * platform's real /compare page. No back-to-top or chat buttons —
 * this package's floating set is exactly those two.
 *
 * Counts mirror SiteHeader's data path exactly: guest cart from
 * localStorage (@/cart/persistence + @/cart/types), refreshed on
 * storage/focus and on the cart's CART_UPDATED_EVENT. SSR renders
 * no badge (values load after mount), avoiding hydration mismatch
 * — same discipline as SiteHeader and the Bazaar header.
 *
 * Doc 33 R2 (mobile-first): tier 1 is THE sticky tier; the white
 * category bar moved OUT of the sticky header so it scrolls away
 * beneath tier 1 on phone (at rest the layout is unchanged; the
 * header's shadow now falls under the navy tier instead of the
 * bar). Tier 1 carries the shared MobileMenuDrawer — a white
 * trigger on the navy tier; the panel is token-surfaced (bg-card /
 * border-border / text-text-*), so it dresses correctly in
 * Circuit's DARK mode too, following the active token set, and
 * the language switcher rides in its footer.
 *
 * Wave R1: the search row moved OUT of the sticky header on
 * phone too — it renders in a navy block directly beneath the
 * header (the SearchForm component mounts a second, phone-only
 * copy) and scrolls away, so the stuck chrome on phone is just
 * the brand/actions row (py-2 + the 44px row ≈ 60px, well inside
 * the §3.3 112px budget; the combined sticky block previously
 * measured ~112–120px). At lg the search renders in-header in
 * the brand row exactly as before, and the phone block hides.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { GUEST_CART_KEY, loadGuestCart } from "@/cart/persistence";
import { cartItemCount } from "@/cart/types";
import { CART_UPDATED_EVENT } from "@/cart/components/AddToCartButton";
import { Icon } from "@/components/ui/icon";
import { DEFAULT_HEADER_MENU } from "@/cms/site-content-types";
import { useThemeView } from "../theme-view";
import { openCartDrawer } from "../cart-drawer-events";
import { CIRCUIT_COLORS } from "./tokens";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick, localePath } from "@/i18n/locale";
import { CIRCUIT_STRINGS } from "./strings";
import { MobileMenuDrawer } from "@/storefront-ux/components/MobileMenuDrawer";
import type { ThemeHeaderProps } from "../slots";
import { BrandLogo } from "../identity";

function CountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-white shadow-sm">
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * The tier-1 search — a plain GET form to /search?q= (SiteHeader's
 * contract), stateless, so it can mount twice: once inside the
 * sticky header (lg, in the brand row) and once in the phone-only
 * block beneath the header that scrolls away (doc 33 wave R1 —
 * only the brand/actions row may stick on phone). The submit
 * button's lg: geometry (36px, inset) only ever applies to the
 * in-header copy; the phone copy keeps the 44px target.
 */
function SearchForm({
  className,
  placeholder,
  searchAria,
  buttonAria,
}: {
  className?: string;
  placeholder: string;
  searchAria: string;
  buttonAria: string;
}) {
  return (
    <form action="/search" role="search" className={className}>
      <div className="relative">
        <input
          type="search"
          name="q"
          placeholder={placeholder}
          aria-label={searchAria}
          className="h-11 w-full rounded-lg border border-white/20 bg-white pl-4 pr-12 text-sm text-text-main shadow-sm transition placeholder:text-text-subtle focus:outline-none focus:ring-2 focus:ring-primary/60"
        />
        <button
          type="submit"
          aria-label={buttonAria}
          className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-md bg-primary text-white transition hover:opacity-90 lg:right-1 lg:top-1 lg:h-9 lg:w-10"
        >
          <Icon name="search" size={18} />
        </button>
      </div>
    </form>
  );
}

export default function CircuitHeader({
  brandName: brandNameProp,
  logoUrl,
  cartCount,
  categories,
  headerMenu,
  stripStartItems,
}: ThemeHeaderProps) {
  const themeView = useThemeView();
  const showFloatingActions = themeView.options.showFloatingActions !== false;

  const { locale } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, CIRCUIT_STRINGS);
  const [localCartCount, setLocalCartCount] = useState(0);

  // Guest-cart count — SiteHeader's exact data path. The compare
  // tray's count is not part of the header props, so the floating
  // compare button carries no badge rather than an invented one.
  useEffect(() => {
    function refresh() {
      const cart = loadGuestCart();
      setLocalCartCount(cart ? cartItemCount(cart) : 0);
    }
    refresh();
    const onStorage = (e: StorageEvent) => {
      if (e.key === GUEST_CART_KEY || e.key === null) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    window.addEventListener(CART_UPDATED_EVENT, refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CART_UPDATED_EVENT, refresh);
    };
  }, []);

  const effectiveCartCount = cartCount ?? localCartCount;
  const menu = headerMenu && headerMenu.length > 0 ? headerMenu : DEFAULT_HEADER_MENU;

  return (
    <>
      <header className="sticky top-0 z-40 shadow-card">
        {/* Tier 1 — dark navy: brand, white search, offers/account/CTA */}
        <div style={{ backgroundColor: CIRCUIT_COLORS.navy }}>
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6 lg:flex-nowrap lg:py-3">
            <MobileMenuDrawer
              brandName={brandName}
              headerMenu={headerMenu}
              stripStartItems={stripStartItems}
              categories={categories}
              triggerClassName="shrink-0 text-white hover:bg-white/10"
              footer={<LanguageSwitcher />}
            />
            <Link
              href={localePath(locale, "/")}
              className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none lg:shrink-0"
              aria-label={brandName}
            >
              {/* White chip behind a merchant logo: the navy header
                  would swallow a dark-on-transparent logo. */}
              <BrandLogo
                brandName={brandName}
                logoUrl={logoUrl}
                monogramClassName="brand-gradient flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-lg font-bold text-white shadow-sm"
                nameClassName="min-w-0 truncate text-lg font-bold leading-tight text-white"
                logoSurfaceClassName="rounded-lg bg-white px-2 py-1"
              />
            </Link>

            {/* Search (lg copy) — inside the sticky header, in the
                brand row. The phone copy lives OUTSIDE the header
                (below) so it scrolls away: on phone only this
                brand/actions row sticks (wave R1). */}
            <SearchForm
              className="hidden lg:order-2 lg:block lg:flex-1"
              placeholder={s.searchPlaceholder}
              searchAria={s.searchAria}
              buttonAria={s.searchButtonAria}
            />

            {/* Right cluster — on phone (<lg) only an icon-only
                44px cart button shows: the language switcher, the
                labelled Offers/Account columns and the gradient
                "সব অফার" CTA are hidden (switcher + account live
                in the MobileMenuDrawer; offers destinations are
                one tap away via the category bar's /shop lead
                link), which also removes the right-edge overflow
                the labelled row + CTA caused at 390px. The header
                must carry its own cart button on phone because the
                floating cart is a merchant option (showFloating-
                Actions) and cannot be the only cart access. At lg
                the switcher + labelled columns + CTA render
                exactly as before and the cart button steps aside. */}
            <div className="order-2 ml-auto flex shrink-0 items-center gap-1 sm:gap-2 lg:order-3 lg:ml-0">
              <LanguageSwitcher className="mr-1 hidden lg:inline-flex" />
              {/* Dark/light toggle — always visible (44px) on phone
                  and desktop, beside the language switcher. */}
              <ThemeToggle className="shrink-0 self-center" />
              <button
                type="button"
                onClick={openCartDrawer}
                aria-label={effectiveCartCount > 0 ? interpolate(s.cartAriaCount, { count: effectiveCartCount }) : s.cartAria}
                className="relative flex h-11 w-11 items-center justify-center rounded-md text-white/85 transition hover:text-white lg:hidden"
              >
                <span className="relative">
                  <Icon name="cart" size={22} />
                  <CountBadge count={effectiveCartCount} />
                </span>
              </button>
              <Link
                href="/shop"
                className="hidden min-h-[44px] min-w-[52px] flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1 text-white/85 transition hover:text-white lg:flex"
              >
                <Icon name="tag" size={22} />
                <span className="text-[11px] font-medium leading-none">{s.offersLabel}</span>
              </Link>
              <Link
                href="/account"
                className="hidden min-h-[44px] min-w-[52px] flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1 text-white/85 transition hover:text-white lg:flex"
              >
                <Icon name="user" size={22} />
                <span className="text-[11px] font-medium leading-none">{s.accountLabel}</span>
              </Link>
              <Link
                href="/shop"
                className="brand-gradient ml-1 hidden h-11 shrink-0 items-center gap-1.5 rounded-lg px-4 text-sm font-bold text-white shadow-md transition hover:opacity-95 lg:inline-flex"
              >
                {s.allOffersCta}
                <Icon name="arrow-right" size={16} />
              </Link>
            </div>
          </div>
        </div>
      </header>

      {/* Search (phone copy) — OUTSIDE the sticky header (wave
          R1): the navy block continues the tier-1 surface so the
          at-rest layout is pixel-identical (py-2 above the brand
          row, pb-2 below the search), but on scroll the search
          slides away and only the ~60px brand/actions row stays
          stuck — the previous single sticky block measured
          ~112–120px on phone, the whole §3.3 budget. */}
      <div className="lg:hidden" style={{ backgroundColor: CIRCUIT_COLORS.navy }}>
        <div className="mx-auto max-w-[1440px] px-4 pb-2 sm:px-6">
          <SearchForm
            placeholder={s.searchPlaceholder}
            searchAria={s.searchAria}
            buttonAria={s.searchButtonAria}
          />
        </div>
      </div>

      {/* Tier 2 — white single-row category bar. OUTSIDE the sticky
          header (doc 33 R2): it scrolls away beneath tier 1 on
          phone; at rest the layout is unchanged. */}
      <nav aria-label={s.navCategoriesAria} className="border-b border-border bg-card">
        <div className="scrollbar-none mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4 sm:px-6">
          <Link
            href="/shop"
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-3 text-sm font-bold text-text-main transition hover:text-primary lg:py-2.5"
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
                className="shrink-0 whitespace-nowrap px-3 py-3 text-sm font-bold text-text-main transition hover:text-primary lg:py-2.5"
              >
                {locale === "bn" ? item.labelBn : item.labelEn || item.labelBn}
              </Link>
            );
          })}
          {(categories ?? []).map((c) => (
            <Link
              key={c.slug}
              href={`/shop?category=${c.slug}`}
              className="shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium text-text-muted transition hover:text-primary lg:py-2.5"
            >
              {c.name[locale] || c.name.bn}
            </Link>
          ))}
          <span aria-hidden="true" className="mx-1 hidden h-5 w-px shrink-0 bg-border md:block" />
          {menu.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className="hidden shrink-0 whitespace-nowrap px-3 py-3 text-sm font-medium text-text-muted transition hover:text-primary md:block lg:py-2.5"
            >
              {locale === "bn" ? item.labelBn : item.labelEn || item.labelBn}
            </Link>
          ))}
        </div>
      </nav>

      {/* Floating edge actions — dark navy buttons on the right
          edge: cart (opens the drawer, real count badge) and
          compare (the platform's real /compare page). Gated by
          the package's showFloatingActions option. */}
      {showFloatingActions ? (
        <div className="fixed right-[max(0px,env(safe-area-inset-right))] top-1/2 z-40 flex -translate-y-1/2 flex-col gap-2">
          <button
            type="button"
            onClick={openCartDrawer}
            aria-label={effectiveCartCount > 0 ? interpolate(s.cartAriaCount, { count: effectiveCartCount }) : s.cartAria}
            className="relative flex h-12 w-12 items-center justify-center rounded-l-xl text-white shadow-pop transition hover:opacity-95"
            style={{ backgroundColor: CIRCUIT_COLORS.navy }}
          >
            <Icon name="cart" size={21} />
            <CountBadge count={effectiveCartCount} />
          </button>
          <Link
            href="/compare"
            aria-label={s.compareAria}
            className="relative flex h-12 w-12 items-center justify-center rounded-l-xl text-white shadow-pop transition hover:opacity-95"
            style={{ backgroundColor: CIRCUIT_COLORS.navy }}
          >
            <Icon name="refresh-ccw" size={20} />
          </Link>
        </div>
      ) : null}
    </>
  );
}
