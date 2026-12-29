"use client";

/**
 * Bazaar Header (doc 24 wave T1 / doc 25 wave S4a) — ThemeHeaderProps.
 *
 * Two tiers, grocery-store layout:
 * - Tier 1 (white): brand left; a wide, soft-rounded search in the
 *   centre (plain GET form to /search?q= — the same contract
 *   SiteHeader uses); icon+label actions on the right — Track Order
 *   (/track), Account (/account), Wishlist (/wishlist, count badge),
 *   Cart (count badge in the primary orange).
 * - Tier 2: a full-width deep-green bar with the category row
 *   (roots from the `categories` prop, each linking
 *   /shop?category=<slug>, plus the header menu links) —
 *   horizontally scrollable on mobile.
 *
 * Doc 33 R2 (mobile-first): below `lg` only tier 1 sticks (the
 * §3.3 sticky budget) — tier 2 renders as the header's sibling so
 * it scrolls away instead of being trapped in the sticky box; at
 * `lg` it re-sticks directly under the 68px main tier and carries
 * the pair's shadow again. The shared MobileMenuDrawer (hamburger
 * in tier 1) carries the CMS menu + categories on phone; its
 * footer slot holds the language switcher.
 *
 * Behaviour differences from Aurora are the package's point:
 * - The cart action OPENS the cart drawer (cart-drawer-events)
 *   instead of linking to /cart — this package owns a drawer
 *   (S4b). The /cart page still exists for deep links.
 * - Floating elements (doc 24 T1): a right-edge cart tab (item
 *   count + subtotal, opens the drawer) and circular call/chat
 *   buttons — both gated by the package's merchant options
 *   (showFloatingCart / showSupportButtons). A back-to-top button
 *   appears after scrolling.
 * - No announcement bar (the reference layout has none). Dark-mode
 *   toggle mounted wave E1 (2026-12-29); package supportsDark: true
 *   since the wave E4 dark delta.
 *
 * Counts mirror SiteHeader's data path exactly: guest cart from
 * localStorage (@/cart/persistence + @/cart/types), wishlist from
 * @/catalog/wishlist, refreshed on storage/focus and on the cart's
 * CART_UPDATED_EVENT so the floating tab stays live. SSR renders no
 * badges (values load after mount), avoiding hydration mismatch —
 * same discipline as SiteHeader.
 *
 * Support buttons: the header's props carry no store phone/WhatsApp
 * (no public setting exposes them to the shell), so both buttons
 * link to /contact — the page where the store's configured contact
 * channels live (the Aurora footer points there for the same
 * reason). No number is invented here.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { formatBdt } from "@advance-ecommerce/validators";
import { WISHLIST_CHANGE_EVENT, getWishlistIds, syncWishlistWithServer } from "@/catalog/wishlist";
import { GUEST_CART_KEY, loadGuestCart } from "@/cart/persistence";
import { cartItemCount, cartSubtotalPoisha } from "@/cart/types";
import { CART_UPDATED_EVENT } from "@/cart/components/AddToCartButton";
import { Icon } from "@/components/ui/icon";
import { useDigitText } from "@/components/ui/numerals";
import { DEFAULT_HEADER_MENU } from "@/cms/site-content-types";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { MobileMenuDrawer } from "@/storefront-ux/components/MobileMenuDrawer";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick, localePath, stripLocalePrefix } from "@/i18n/locale";
import { useThemeView } from "../theme-view";
import { BAZAAR_STRINGS } from "./strings";
import { openCartDrawer } from "../cart-drawer-events";
import type { ThemeHeaderProps } from "../slots";
import { BrandLogo } from "../identity";

function OrangeBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary-strong px-1 text-[11px] font-bold text-primary-foreground shadow-sm">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default function BazaarHeader({
  brandName: brandNameProp,
  logoUrl,
  cartCount,
  categories,
  headerMenu,
  stripStartItems,
}: ThemeHeaderProps) {
  const digits = useDigitText();
  const { locale, t } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, BAZAAR_STRINGS);
  const themeView = useThemeView();
  const showFloatingCart = themeView.options.showFloatingCart !== false;
  const showSupportButtons = themeView.options.showSupportButtons !== false;

  const [localCartCount, setLocalCartCount] = useState(0);
  const [cartTotalPoisha, setCartTotalPoisha] = useState(0);
  const [wishlistCount, setWishlistCount] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  // Wave F1 (mobile header modernization): below lg the search bar
  // leaves the header — a search icon in the top row opens a
  // top sheet (autofocus input, recent searches, category chips).
  // Desktop keeps the inline bar, unchanged.
  const [searchOpen, setSearchOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!searchOpen) return;
    try {
      const raw = window.localStorage.getItem("bazaar-recent-searches");
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      setRecentSearches(
        Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(0, 6) : [],
      );
    } catch {
      setRecentSearches([]);
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => searchInputRef.current?.focus(), 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSearchOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      searchTriggerRef.current?.focus();
    };
  }, [searchOpen]);

  const rememberSearch = (q: string) => {
    const term = q.trim();
    if (!term) return;
    try {
      const next = [term, ...recentSearches.filter((r) => r !== term)].slice(0, 6);
      window.localStorage.setItem("bazaar-recent-searches", JSON.stringify(next));
      setRecentSearches(next);
    } catch {
      /* storage unavailable — search still submits */
    }
  };
  // Doc 33 R3: on PDP + checkout the page's own sticky buy/checkout
  // bar owns the bottom edge — the floating support column hides
  // there instead of competing with it.
  const pathname = usePathname();
  // SEO wave 2: compare against the UNPREFIXED path so a /en/product/…
  // URL is recognised as the buy surface exactly like /product/….
  const barePathname = pathname ? stripLocalePrefix(pathname) : null;
  const onBuySurface = barePathname !== null && (barePathname.startsWith("/product/") || barePathname === "/checkout");
  // Bundle A (responsive rebuild): the floating cart tab must not
  // compete with the cart page's own total bar or any checkout
  // surface — same route-suppression pattern as onBuySurface.
  const onCartOrCheckout =
    barePathname !== null &&
    (barePathname === "/cart" ||
      barePathname === "/checkout" ||
      barePathname.startsWith("/checkout/"));
  // Mobile bottom tab bar suppression list — MUST stay identical to
  // the spacer predicate in footer.tsx: PDP (its sticky buy bar owns
  // the bottom edge), checkout, and /cart (its own total bar).
  const showBottomNav =
    barePathname !== null &&
    barePathname !== "/cart" &&
    barePathname !== "/checkout" &&
    !barePathname.startsWith("/checkout/") &&
    !barePathname.startsWith("/product/");
  // Drawer-open signal: cart-drawer-events exposes only an OPEN
  // event (no close/state), but every platform drawer (cart,
  // mobile menu, modal) locks body scroll while open — the shared
  // Drawer sets `document.body.style.overflow = "hidden"` for its
  // whole lifetime. Observing that style is the one clean,
  // already-existing signal that a z-50 drawer is up, so the z-40
  // floating cart tab can stand down instead of sitting under /
  // alongside the drawer.
  const [bodyScrollLocked, setBodyScrollLocked] = useState(false);
  useEffect(() => {
    const sync = () => setBodyScrollLocked(document.body.style.overflow === "hidden");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);

  // Guest-cart + wishlist counts — SiteHeader's exact data path.
  useEffect(() => {
    // Logged-in customers: reconcile the local wishlist with the
    // server copy; a changed list fires WISHLIST_CHANGE_EVENT, which
    // refresh() below already listens to. Guests: a cheap 401.
    void syncWishlistWithServer();
    function refresh() {
      const cart = loadGuestCart();
      setLocalCartCount(cart ? cartItemCount(cart) : 0);
      setCartTotalPoisha(cart ? cartSubtotalPoisha(cart) : 0);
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

  // Back-to-top visibility.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 600);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const effectiveCartCount = cartCount ?? localCartCount;
  const menu = headerMenu && headerMenu.length > 0 ? headerMenu : DEFAULT_HEADER_MENU;

  const actions: ReadonlyArray<{
    href: string;
    label: string;
    icon: "package" | "user" | "heart";
    badge?: number;
  }> = [
    { href: "/track", label: s.trackOrderAction, icon: "package" },
    { href: "/account", label: s.signInAction, icon: "user" },
    { href: "/wishlist", label: s.wishlistAction, icon: "heart", badge: wishlistCount },
  ];

  return (
    <>
      <header className="sticky top-0 z-40 shadow-card lg:shadow-none">
        {/* Tier 1 — white: brand, search, actions. The ONLY tier
            that sticks below lg (doc 33 §3.3): phone stuck height =
            py-2 (16) + 44px row + 8px gap + 44px search row = 112px,
            exactly the budget. Tier 2 lives outside this header so
            it can scroll away (see below). */}
        <div className="bg-card">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:gap-x-4 sm:px-6 lg:flex-nowrap lg:py-3">
            <MobileMenuDrawer
              brandName={brandName}
              logoUrl={logoUrl}
              headerMenu={headerMenu}
              stripStartItems={stripStartItems}
              categories={categories}
              footer={<LanguageSwitcher className="[&_button]:relative [&_button]:after:absolute [&_button]:after:inset-x-0 [&_button]:after:-bottom-[6px] [&_button]:after:-top-[6px] [&_button]:after:content-['']" />}
              triggerClassName="rounded-full text-nav"
              panelClassName="border-r-4 border-primary"
            />
            <Link
              href={localePath(locale, "/")}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 lg:flex-none"
              aria-label={brandName}
              title={brandName}
            >
              {/* Merchant logo when set (fixed capped box, no shift);
                  otherwise the monogram tile + name. Bundle A: no
                  truncation on phones — the name wraps to two lines
                  at a slightly smaller size (and the tile shrinks
                  below 420px) so a typical store name stays fully
                  readable at 360px; the `title` above is the floor.
                  Desktop keeps the old single-line truncate. */}
              <BrandLogo
                brandName={brandName}
                logoUrl={logoUrl}
                monogramClassName="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-nav text-lg font-bold text-nav-foreground min-[420px]:h-10 min-[420px]:w-10"
                nameClassName="min-w-0 text-base font-bold leading-tight text-text-main [overflow-wrap:anywhere] min-[420px]:text-lg lg:truncate"
              />
            </Link>

            {/* Search — GET form to /search, SiteHeader's contract.
                Wave F1: desktop only; mobile uses the search icon +
                top sheet below, so the sticky mobile header is one
                slim row (py-2 + 44px = 60px). */}
            <form
              action="/search"
              role="search"
              className="order-3 hidden w-full lg:order-2 lg:block lg:w-auto lg:flex-1"
            >
              <div className="relative">
                <input
                  type="search"
                  name="q"
                  placeholder={s.searchPlaceholder}
                  aria-label={s.searchAria}
                  className="h-11 w-full rounded-full border border-input bg-muted pl-4 pr-12 text-sm text-text-main shadow-sm transition placeholder:text-text-subtle focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
                />
                <button
                  type="submit"
                  aria-label={s.searchButtonAria}
                  className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground transition hover:opacity-90"
                >
                  <Icon name="search" size={18} />
                </button>
              </div>
            </form>

            {/* Actions — icon + small label, like the reference tier.
                Below lg only the cart stays in the sticky row: the
                language switcher and the labelled track/account/
                wishlist actions live in the MobileMenuDrawer there,
                so the brand keeps its room and the tier stays within
                the 112px sticky budget. At lg the full row returns,
                unchanged. */}
            <div className="order-2 ml-auto flex shrink-0 items-start gap-1 sm:gap-2 lg:order-3 lg:ml-0">
              {/* Bundle A: the shared switcher's buttons are 32px
                  tall; an invisible ::after halo (+6px above/below)
                  grows their hit area to 44px without changing the
                  pill's visual size or the 68px tier-1 height the
                  tier-2 sticky offset depends on. */}
              <LanguageSwitcher className="mr-1 hidden self-center lg:inline-flex [&_button]:relative [&_button]:after:absolute [&_button]:after:inset-x-0 [&_button]:after:-bottom-[6px] [&_button]:after:-top-[6px] [&_button]:after:content-['']" />
              {/* Dark/light toggle — always visible (44px) on phone
                  and desktop, beside the language switcher. */}
              {/* Mobile search icon (wave F1) — opens the search
                  sheet; 44px target, orange-tinted chip so it reads
                  as the primary action beside toggle + cart. */}
              <button
                ref={searchTriggerRef}
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label={s.searchAria}
                aria-haspopup="dialog"
                aria-expanded={searchOpen}
                className="flex h-11 w-11 shrink-0 items-center justify-center self-center rounded-full bg-secondary text-primary-strong transition hover:opacity-90 lg:hidden"
              >
                <Icon name="search" size={20} />
              </button>
              <ThemeToggle className="shrink-0 self-center" />
              {actions.map((a) => (
                <Link
                  key={a.href}
                  href={a.href}
                  className="relative hidden min-h-[44px] min-w-[52px] flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1 text-text-muted transition hover:text-primary lg:flex"
                >
                  <span className="relative">
                    <Icon name={a.icon} size={23} />
                    {a.badge !== undefined ? <OrangeBadge count={a.badge} /> : null}
                  </span>
                  <span className="text-[11px] font-medium leading-none">{a.label}</span>
                </Link>
              ))}
              <button
                type="button"
                onClick={openCartDrawer}
                aria-label={effectiveCartCount > 0 ? interpolate(effectiveCartCount === 1 ? s.cartDrawerAriaCountOne : s.cartDrawerAriaCount, { count: effectiveCartCount }) : s.cartDrawerAria}
                className="relative flex min-h-[44px] min-w-[52px] flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1 text-text-muted transition hover:text-primary"
              >
                <span className="relative">
                  <Icon name="cart" size={23} />
                  <OrangeBadge count={effectiveCartCount} />
                </span>
                <span className="hidden text-[11px] font-medium leading-none lg:block">{s.cartLabel}</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Tier 2 — deep-green category bar. A sibling of the header
          (doc 33 R2): in normal flow below lg, so it scrolls away
          under the stuck tier 1; at lg it sticks under the 68px
          main tier (py-3 24px + 44px row) and carries the shadow
          the header used to cast below it. */}
      <nav
        aria-label={s.categoriesAria}
        className="bg-nav text-nav-foreground lg:sticky lg:top-[68px] lg:z-30 lg:shadow-card"
      >
          <div className="mx-auto flex max-w-[1440px] items-stretch px-4 sm:px-6">
            {/* Category scroller — categories only. Bundle A: every
                link is a 44px touch target on mobile (the theme
                idiom), relaxing at lg. */}
            {/* Wave F1: on mobile the strip becomes horizontally
                scrollable pill chips (All Categories = orange pill);
                desktop keeps the flat bar links. */}
            <div className="scrollbar-none flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-2 lg:gap-1 lg:py-0">
              <Link
                href="/shop"
                className="flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground shadow-sm transition hover:opacity-90 lg:min-h-0 lg:rounded-none lg:bg-transparent lg:px-3 lg:text-nav-foreground lg:shadow-none lg:hover:bg-nav-foreground/10 lg:hover:opacity-100"
              >
                <Icon name="grid" size={16} />
                {s.allCategories}
              </Link>
              {/* Strip start items (wave J1): owner brand/custom
                  links pinned before the categories. */}
              {(stripStartItems ?? []).map((item) => {
                const external = /^https?:\/\//.test(item.href);
                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    className="flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full bg-nav-foreground/20 px-4 py-2.5 text-sm font-bold text-nav-foreground transition hover:bg-nav-foreground/30 lg:min-h-0 lg:rounded-none lg:bg-transparent lg:px-3 lg:hover:bg-nav-foreground/10"
                  >
                    {locale === "bn" ? item.labelBn : item.labelEn || item.labelBn}
                  </Link>
                );
              })}
              {(categories ?? []).map((c) => (
                <Link
                  key={c.slug}
                  href={`/shop?category=${c.slug}`}
                  className="flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full bg-nav-foreground/10 px-4 py-2.5 text-sm font-medium text-nav-foreground/90 transition hover:bg-nav-foreground/20 hover:text-nav-foreground lg:min-h-0 lg:rounded-none lg:bg-transparent lg:px-3 lg:hover:bg-nav-foreground/10"
                >
                  {c.name[locale] || c.name.bn}
                </Link>
              ))}
            </div>
            {/* Utility links (track / FAQ / blog / contact …) —
                Bundle A: at md+ they live OUTSIDE the scroller in a
                fixed right-hand group, so at 768px they are always
                visible instead of hiding behind a sideways scroll.
                Below md they stay hidden here; the MobileMenuDrawer
                carries them, as before. */}
            <div className="hidden shrink-0 items-center md:flex">
              <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-nav-foreground/20" />
              {menu.map((item) => {
                const external = /^https?:\/\//.test(item.href);
                const linkClass =
                  "flex min-h-[44px] shrink-0 items-center gap-1 whitespace-nowrap px-3 py-2.5 text-sm font-medium text-nav-foreground/90 transition hover:bg-nav-foreground/10 hover:text-nav-foreground lg:min-h-0";
                const label = locale === "bn" ? item.labelBn : item.labelEn || item.labelBn;
                if (item.children.length === 0) {
                  return (
                    <Link
                      key={item.id}
                      href={item.href}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className={linkClass}
                    >
                      {label}
                    </Link>
                  );
                }
                // Merchant-added sub-menu (Admin → Content): a real
                // desktop dropdown — hover or keyboard focus opens
                // it. Before this, children only rendered in the
                // mobile drawer, so an added sub-menu silently
                // never appeared on desktop (2026-12-19).
                return (
                  <div key={item.id} className="group relative shrink-0">
                    <Link
                      href={item.href}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      aria-haspopup="true"
                      className={linkClass}
                    >
                      {label}
                      <Icon
                        name="chevron-down"
                        size={14}
                        className="transition-transform duration-200 group-hover:rotate-180"
                      />
                    </Link>
                    <div className="invisible absolute right-0 top-full z-50 min-w-52 translate-y-1 rounded-b-lg border border-border bg-card py-1.5 opacity-0 shadow-pop transition duration-200 group-hover:visible group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:visible group-focus-within:translate-y-0 group-focus-within:opacity-100">
                      {item.children.map((child) => {
                        const childExternal = /^https?:\/\//.test(child.href);
                        return (
                          <Link
                            key={child.id}
                            href={child.href}
                            {...(childExternal
                              ? { target: "_blank", rel: "noopener noreferrer" }
                              : {})}
                            className="flex min-h-[44px] items-center whitespace-nowrap px-4 py-2.5 text-sm font-medium text-text-main transition hover:bg-muted hover:text-primary"
                          >
                            {locale === "bn" ? child.labelBn : child.labelEn || child.labelBn}
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
      </nav>

      {/* Mobile search sheet (wave F1) — slides from the top over
          a dimmed backdrop. Same GET /search?q= contract as the
          desktop bar (unprefixed; middleware applies the visitor's
          locale cookie, exactly like the old mobile bar). Recent
          searches persist in localStorage; category chips reuse the
          header's categories prop. Esc/backdrop/close dismiss,
          body scroll locks, focus returns to the search icon. */}
      {searchOpen
        ? createPortal(
            <div className="fixed inset-0 z-[70] lg:hidden" role="dialog" aria-modal="true" aria-label={s.searchAria}>
          <button
            type="button"
            aria-label={s.searchCloseAria}
            onClick={() => setSearchOpen(false)}
            className="absolute inset-0 h-full w-full cursor-default bg-text-main/45 backdrop-blur-[2px]"
          />
          <div className="absolute inset-x-0 top-0 rounded-b-[28px] bg-card px-4 pb-6 pt-[max(1rem,env(safe-area-inset-top))] shadow-pop motion-safe:animate-fade-slide-in">
            <form
              action="/search"
              role="search"
              onSubmit={(e) => {
                const q = new FormData(e.currentTarget).get("q");
                if (typeof q === "string") rememberSearch(q);
              }}
            >
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-primary-strong">
                    <Icon name="search" size={20} />
                  </span>
                  <input
                    ref={searchInputRef}
                    type="search"
                    name="q"
                    placeholder={s.searchPlaceholder}
                    aria-label={s.searchAria}
                    autoComplete="off"
                    enterKeyHint="search"
                    className="h-12 w-full rounded-full border border-input bg-muted pl-11 pr-4 text-base text-text-main shadow-sm transition placeholder:text-text-subtle focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
                  />
                </div>
                <button
                  type="submit"
                  aria-label={s.searchButtonAria}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition hover:opacity-90"
                >
                  <Icon name="arrow-right" size={20} />
                </button>
                <button
                  type="button"
                  onClick={() => setSearchOpen(false)}
                  aria-label={s.searchCloseAria}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted transition hover:bg-muted hover:text-text-main"
                >
                  <Icon name="x" size={20} />
                </button>
              </div>
            </form>

            {recentSearches.length > 0 ? (
              <div className="mt-5">
                <div className="flex items-center justify-between">
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-text-subtle">
                    <Icon name="clock" size={14} />
                    {s.recentSearches}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        window.localStorage.removeItem("bazaar-recent-searches");
                      } catch {
                        /* ignore */
                      }
                      setRecentSearches([]);
                    }}
                    className="flex min-h-[44px] items-center px-2 text-xs font-medium text-primary-strong"
                  >
                    {s.clearRecentSearches}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {recentSearches.map((term) => (
                    <Link
                      key={term}
                      href={`/search?q=${encodeURIComponent(term)}`}
                      onClick={() => setSearchOpen(false)}
                      className="flex min-h-[44px] items-center gap-1.5 rounded-full bg-muted px-4 py-2 text-sm font-medium text-text-main transition hover:bg-secondary"
                    >
                      <Icon name="clock" size={14} className="text-text-subtle" />
                      {term}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}

            {(categories ?? []).length > 0 ? (
              <div className="mt-5">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-text-subtle">
                  <Icon name="trend-up" size={14} />
                  {s.popularCategories}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(categories ?? []).slice(0, 8).map((c) => (
                    <Link
                      key={c.slug}
                      href={`/shop?category=${c.slug}`}
                      onClick={() => setSearchOpen(false)}
                      className="flex min-h-[44px] items-center rounded-full border border-border bg-card px-4 py-2 text-sm font-medium text-text-main transition hover:border-primary hover:text-primary-strong"
                    >
                      {c.name[locale] || c.name.bn}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
            </div>
            </div>,
            document.body,
          )
        : null}

      {/* Floating cart tab — right edge, count + total; opens the
          drawer. Rendered only when the merchant option is on and
          the cart is non-empty (an empty ৳0 tab is pure noise).
          Bundle A: suppressed on /cart and checkout routes (their
          own bars own the edge — at 320–390px the tab covered the
          checkout hero) and while a drawer/modal holds the body
          scroll lock (the z-50 drawer sits above this z-40 tab;
          the tab now stands down instead of showing alongside). */}
      {showFloatingCart && effectiveCartCount > 0 && !onCartOrCheckout && !bodyScrollLocked ? (
        <button
          type="button"
          onClick={openCartDrawer}
          aria-label={interpolate(effectiveCartCount === 1 ? s.floatingCartAriaOne : s.floatingCartAria, { count: effectiveCartCount, total: formatBdt(cartTotalPoisha) })}
          className="fixed right-[max(0px,env(safe-area-inset-right))] top-1/3 z-40 flex flex-col items-center gap-0.5 rounded-l-lg bg-primary-strong px-2.5 py-3 text-primary-foreground shadow-pop transition hover:opacity-95"
        >
          <Icon name="cart" size={20} />
          <span className="text-[11px] font-bold leading-tight">
            {digits(interpolate(effectiveCartCount === 1 ? s.itemCountShortOne : s.itemCountShort, { count: effectiveCartCount }))}
          </span>
          <span className="text-[11px] font-semibold leading-tight">
            {digits(formatBdt(cartTotalPoisha))}
          </span>
        </button>
      ) : null}

      {/* Floating support buttons — call/chat; both route to
          /contact (see header comment: no public phone/WhatsApp
          setting reaches the header). They stand down while a
          drawer/sheet/modal holds the body scroll lock (same
          bodyScrollLocked signal as the floating cart tab) or the
          search sheet is open, so they never float sharp above a
          dimmed backdrop. */}
      {showSupportButtons && !onBuySurface && !bodyScrollLocked && !searchOpen ? (
        <div className="fixed bottom-[max(6rem,calc(env(safe-area-inset-bottom)+5.5rem))] right-[max(0.75rem,env(safe-area-inset-right))] z-40 flex flex-col gap-2 lg:bottom-[max(1.5rem,env(safe-area-inset-bottom))]">
          <Link
            href="/contact"
            aria-label={s.chatContactAria}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-success text-white shadow-pop transition hover:opacity-90"
          >
            <Icon name="info" size={20} />
          </Link>
          <Link
            href="/contact"
            aria-label={s.callOrderAria}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-info text-white shadow-pop transition hover:opacity-90"
          >
            <Icon name="phone" size={20} />
          </Link>
          {scrolled ? (
            <button
              type="button"
              aria-label={s.backToTopAria}
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-pop transition hover:opacity-90"
            >
              <Icon name="chevron-down" size={20} className="rotate-180" />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Mobile bottom tab bar (Bundle A, ghorerbazar pattern) —
          <lg only. Home / Shop / Categories (opens the shared
          MobileMenuDrawer, whose panel carries the category tree) /
          Cart (opens the cart drawer, badge mirrors tier 1) /
          Account. Suppressed via showBottomNav on PDP, checkout and
          /cart; footer.tsx renders an in-flow spacer of exactly this
          bar's height (56px + safe-area inset) under the SAME
          predicate so the bar never covers footer content. Labels
          come from the common dictionary (useLocale().t) — no new
          theme strings needed. */}
      {/* Hidden while a drawer/sheet holds the body scroll lock:
          the tab bar must never cover the menu drawer's language
          footer (or sit sharp above a search-sheet backdrop). */}
      {showBottomNav && !bodyScrollLocked && !searchOpen ? (
        <nav
          aria-label={t.menu}
          className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_12px_rgba(30,42,50,0.08)] lg:hidden"
        >
          <div className="mx-auto flex max-w-[560px] items-stretch">
            <Link
              href={localePath(locale, "/")}
              aria-current={barePathname === "/" ? "page" : undefined}
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition hover:text-primary ${barePathname === "/" ? "font-semibold text-primary" : "text-text-muted"}`}
            >
              <Icon name="home" size={22} />
              {t.home}
            </Link>
            <Link
              href="/shop"
              aria-current={barePathname === "/shop" ? "page" : undefined}
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition hover:text-primary ${barePathname === "/shop" ? "font-semibold text-primary" : "text-text-muted"}`}
            >
              <Icon name="shop" size={22} />
              {t.shop}
            </Link>
            {/* Categories — a second MobileMenuDrawer instance: its
                44px trigger fills the tab (pb-5 lifts the icon clear
                of the label), and the label below is
                pointer-events-none so taps fall through to the
                trigger. */}
            <div className="relative flex flex-1">
              <MobileMenuDrawer
                brandName={brandName}
                logoUrl={logoUrl}
                headerMenu={headerMenu}
                stripStartItems={stripStartItems}
                categories={categories}
                footer={<LanguageSwitcher className="[&_button]:relative [&_button]:after:absolute [&_button]:after:inset-x-0 [&_button]:after:-bottom-[6px] [&_button]:after:-top-[6px] [&_button]:after:content-['']" />}
                triggerClassName="w-full flex-1 pb-5"
                panelClassName="border-r-4 border-primary"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-1.5 text-center text-[10px] font-medium text-text-muted"
              >
                {t.categories}
              </span>
            </div>
            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={effectiveCartCount > 0 ? interpolate(effectiveCartCount === 1 ? s.cartDrawerAriaCountOne : s.cartDrawerAriaCount, { count: effectiveCartCount }) : s.cartDrawerAria}
              className="flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-medium text-text-muted transition hover:text-primary"
            >
              <span className="relative">
                <Icon name="cart" size={22} />
                <OrangeBadge count={effectiveCartCount} />
              </span>
              {t.cart}
            </button>
            <Link
              href="/account"
              aria-current={barePathname.startsWith("/account") ? "page" : undefined}
              className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition hover:text-primary ${barePathname.startsWith("/account") ? "font-semibold text-primary" : "text-text-muted"}`}
            >
              <Icon name="user" size={22} />
              {t.account}
            </Link>
          </div>
        </nav>
      ) : null}
    </>
  );
}
