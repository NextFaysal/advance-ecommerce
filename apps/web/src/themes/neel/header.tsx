"use client";

/**
 * Neel Header (doc 27 T-E) — ThemeHeaderProps.
 *
 * Two tiers, classic marketplace shape:
 * - A slim pale top strip: a short delivery line on the left and
 *   real text links on the right — আমাদের সম্পর্কে (/about),
 *   Track Order (/track), Sign In (/account), Register (/account —
 *   the account page carries both forms; there is no separate
 *   register route), সাহায্য (/kb). Every href was checked against
 *   the app routes; nothing decorative is linked anywhere.
 * - The main tier sits on this package's blue gradient: the store
 *   name in white, a wide white search box (plain GET form to
 *   /search?q= — the same contract SiteHeader uses), then text
 *   links Sign In / Register and the Wishlist / Compare / Cart
 *   icon buttons with count badges. /compare is a real route of
 *   this app, so the Compare button is shown. The cart button
 *   OPENS this package's cart drawer (cart-drawer-events), like
 *   the other drawer-owning packages; /cart stays for deep links.
 *
 * The package's signature CIRCULAR category row is part of the
 * home composition (home-sections.tsx), not this header, so on
 * non-home pages the header alone carries the chrome.
 *
 * Counts mirror SiteHeader's data path exactly: guest cart from
 * localStorage (@/cart/persistence + @/cart/types), wishlist from
 * @/catalog/wishlist, refreshed on storage/focus and on the cart's
 * CART_UPDATED_EVENT. SSR renders no badges (values load after
 * mount), avoiding hydration mismatch — same discipline as
 * SiteHeader. No dark-mode toggle: the package is light-first
 * (supportsDark: false).
 *
 * Doc 33 R2 (mobile-first): the pale strip scrolls away and the
 * gradient tier alone sticks — the root is now a fragment with
 * the strip as a sibling above the sticky tier. The tier carries
 * the shared MobileMenuDrawer (white trigger on the gradient,
 * switcher in the drawer's footer), which is why this header now
 * also consumes the `categories` + `headerMenu` props it
 * previously ignored — same props, same shell data path. Phone
 * heights are tightened to the 112px sticky budget (py-2 + 44px
 * brand/actions row + 44px search row; search submit 36px → 44px
 * on phone); lg restores today's geometry exactly.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { WISHLIST_CHANGE_EVENT, getWishlistIds, syncWishlistWithServer } from "@/catalog/wishlist";
import { GUEST_CART_KEY, loadGuestCart } from "@/cart/persistence";
import { cartItemCount } from "@/cart/types";
import { CART_UPDATED_EVENT } from "@/cart/components/AddToCartButton";
import { Icon } from "@/components/ui/icon";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick, localePath } from "@/i18n/locale";
import { NEEL_STRINGS } from "./strings";
import { MobileMenuDrawer } from "@/storefront-ux/components/MobileMenuDrawer";
import { openCartDrawer } from "../cart-drawer-events";
import { NEEL_HEADER_GRADIENT } from "./tokens";
import type { ThemeHeaderProps } from "../slots";
import { BrandLogo } from "../identity";

function WhiteBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-white shadow-sm">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default function NeelHeader({
  brandName: brandNameProp,
  logoUrl,
  cartCount,
  categories,
  headerMenu,
  stripStartItems,
}: ThemeHeaderProps) {
  const { locale } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, NEEL_STRINGS);
  const stripLinks: ReadonlyArray<{ href: string; label: string }> = [
    { href: "/about", label: s.aboutUs },
    { href: "/track", label: s.trackOrder },
    { href: "/account", label: s.signIn },
    { href: "/account", label: s.register },
    { href: "/kb", label: s.help },
  ];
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

  return (
    <>
      {/* Slim pale top strip — real links only. Scrolls away on
          phone (doc 33 R2: only the gradient tier sticks). */}
      <div className="bg-surface-2 text-text-muted">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-1.5 text-xs sm:px-6">
          <span className="hidden truncate font-medium sm:block">
            {s.stripDelivery}
          </span>
          <nav aria-label={s.quickLinksAria} className="scrollbar-none flex min-w-0 flex-nowrap items-center gap-x-4 gap-y-1 overflow-x-auto lg:flex-wrap lg:overflow-visible">
            {stripLinks.map((l) => (
              <Link
                key={l.label}
                href={l.href}
                className="shrink-0 whitespace-nowrap font-medium transition hover:text-primary"
              >
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      {/* Main tier — blue gradient: brand, search, actions. THE
          sticky tier (doc 33 §3.3); the gradient rides on the
          header element itself so the tier inside keeps its exact
          structure. */}
      <header className="sticky top-0 z-40 shadow-card" style={{ backgroundImage: NEEL_HEADER_GRADIENT }}>
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6 lg:flex-nowrap lg:py-3.5">
          <MobileMenuDrawer
            brandName={brandName}
            headerMenu={headerMenu}
            stripStartItems={stripStartItems}
            categories={categories}
            triggerClassName="shrink-0 text-white hover:bg-white/10"
            footer={<LanguageSwitcher />}
          />
          <Link href={localePath(locale, "/")} className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none lg:shrink-0" aria-label={brandName}>
            {/* White chip behind a merchant logo: the deep-blue
                header would swallow a dark-on-transparent logo. */}
            <BrandLogo
              brandName={brandName}
              logoUrl={logoUrl}
              monogramClassName="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-white/15 text-lg font-bold text-white ring-1 ring-white/30"
              nameClassName="min-w-0 truncate text-lg font-bold leading-tight text-white"
              logoSurfaceClassName="rounded-md bg-white px-2 py-1"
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
                className="h-11 w-full rounded-md border border-white/40 bg-white pl-4 pr-12 text-sm text-text-main shadow-sm transition placeholder:text-text-subtle focus:outline-none focus:ring-2 focus:ring-white/60"
              />
              <button
                type="submit"
                aria-label={s.searchSubmitAria}
                className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-sm bg-accent text-white transition hover:opacity-90 lg:right-1 lg:top-1 lg:h-9 lg:w-10"
              >
                <Icon name="search" size={18} />
              </button>
            </div>
          </form>

          {/* Actions — on phone (<lg) the cluster shrinks to
              icon-only 44px wishlist + cart buttons: the language
              switcher and the labelled Compare column are hidden
              (the switcher lives in the MobileMenuDrawer's
              footer; account/track/wishlist live in its body),
              so the stuck gradient tier stays inside the 112px
              budget. The Sign In / Register stack keeps its
              md:flex gate, and at lg the switcher + full labelled
              columns render exactly as before. */}
          <div className="order-2 ml-auto flex shrink-0 items-center gap-1 sm:gap-2 lg:order-3 lg:ml-0">
            <LanguageSwitcher className="mr-1 hidden lg:inline-flex" />
            {/* Dark/light toggle — always visible (44px) on phone
                and desktop, beside the language switcher. */}
            <ThemeToggle className="shrink-0 self-center" />
            <div className="mr-1 hidden flex-col items-end leading-tight md:flex">
              <Link href="/account" className="text-[13px] font-bold text-white transition hover:underline">
                {s.signIn}
              </Link>
              <Link href="/account" className="text-xs font-medium text-white/75 transition hover:text-white hover:underline">
                {s.register}
              </Link>
            </div>
            <Link
              href="/wishlist"
              aria-label={wishlistCount > 0 ? interpolate(s.wishlistAriaCount, { count: wishlistCount }) : s.wishlistAria}
              className="relative hidden h-11 w-11 items-center justify-center lg:flex rounded-md text-white/90 transition hover:bg-white/10 hover:text-white lg:h-auto lg:w-auto lg:min-w-[52px] lg:flex-col lg:gap-0.5 lg:px-1.5 lg:py-1"
            >
              <span className="relative">
                <Icon name="heart" size={23} />
                <WhiteBadge count={wishlistCount} />
              </span>
              <span className="hidden text-[11px] font-medium leading-none lg:block">{s.wishlistLabel}</span>
            </Link>
            <Link
              href="/compare"
              aria-label={s.compareAria}
              className="relative hidden min-w-[52px] flex-col items-center gap-0.5 rounded-md px-1.5 py-1 text-white/90 transition hover:bg-white/10 hover:text-white lg:flex"
            >
              <Icon name="refresh-ccw" size={23} />
              <span className="text-[11px] font-medium leading-none">{s.compareLabel}</span>
            </Link>
            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={effectiveCartCount > 0 ? interpolate(s.cartAriaCount, { count: effectiveCartCount }) : s.cartAria}
              className="relative flex h-11 w-11 items-center justify-center rounded-md text-white/90 transition hover:bg-white/10 hover:text-white lg:h-auto lg:w-auto lg:min-w-[52px] lg:flex-col lg:gap-0.5 lg:px-1.5 lg:py-1"
            >
              <span className="relative">
                <Icon name="cart" size={23} />
                <WhiteBadge count={effectiveCartCount} />
              </span>
              <span className="hidden text-[11px] font-medium leading-none lg:block">{s.cartLabel}</span>
            </button>
          </div>
        </div>
      </header>
    </>
  );
}
