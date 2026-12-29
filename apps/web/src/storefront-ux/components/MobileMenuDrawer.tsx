"use client";

/**
 * MobileMenuDrawer — THE shared mobile menu (doc 33 §3.3, wave R1;
 * creative modern redesign wave F2, 2026-12-29).
 *
 * Before doc 33 no theme had a phone menu at all: the CMS header
 * menu was `hidden` below md and site navigation on a phone meant
 * scrolling to the footer. §3.3's answer is ONE drawer every theme
 * header mounts — themes never invent their own.
 *
 * F2 anatomy (all below `lg`, token colours only so every theme —
 * including dark deltas — dresses it in its own identity):
 * - brand zone on the theme's soft gradient: logo (or gradient
 *   initial avatar) + dynamic store name + optional tagline prop,
 *   close button in a card chip;
 * - quick-action tile row: Track Order / Wishlist / Cart / Account
 *   with live badge counts read from the same guest-cart/wishlist
 *   stores the headers use (no new fetch, SSR renders no badges);
 * - a prominent brand-gradient "all products" shop bar;
 * - category list with image thumbnails (initial-avatar fallback),
 *   product-count chips and chevrons; children indented;
 * - CMS menu as a clean secondary list (children indented);
 * - footer slot — themes mount the language switcher there. NO
 *   second ThemeToggle here: a duplicate instance would hold stale
 *   isDark state (wave E1); the header toggle stays the one switch.
 *
 * Data: the drawer invents NO fetch. It consumes the exact props
 * every header already receives (ThemeHeaderProps): the CMS
 * `headerMenu` (visible-filtered by the shell; DEFAULT_HEADER_MENU
 * fallback, mirroring SiteHeader) and the public category tree
 * `categories` (undefined = still loading, [] = none). Labels pick
 * exactly as the headers do today: menu items
 * `locale === "en" && labelEn ? labelEn : labelBn`; categories
 * `name[locale] || name.bn`. Category links keep the platform
 * contract `/shop?category=<slug>`.
 *
 * Behaviour mirrors the platform drawers (doc 32 cart drawers +
 * doc 31 MobileNav): role="dialog" aria-modal, Escape closes, body
 * scroll locks while open, route change closes, focus is trapped
 * inside the panel and returns to the trigger on close. Motion is
 * the left-edge slide-in (.anim-drawer-in-left) + a short staggered
 * row fade (.anim-fade-in with capped delay), both silenced by the
 * global reduced-motion rule. Safe-area padding closes the panel.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { useDigitText } from "@/components/ui/numerals";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { DEFAULT_HEADER_MENU, type SiteMenuItem, type StripStartItem } from "@/cms/site-content-types";
import type { PublicCategoryNode } from "@/catalog/category-tree";
import { WISHLIST_CHANGE_EVENT, getWishlistIds } from "@/catalog/wishlist";
import { GUEST_CART_KEY, loadGuestCart } from "@/cart/persistence";
import { cartItemCount } from "@/cart/types";
import { CART_UPDATED_EVENT } from "@/cart/components/AddToCartButton";

export interface MobileMenuDrawerProps {
  /** Store name shown in the drawer brand zone (headers already have it). */
  brandName?: string;
  /** Merchant logo (branding.logo_url); brand zone shows it when set. */
  logoUrl?: string | null;
  /** Optional store tagline (identity general.tagline) under the name. */
  tagline?: string;
  /** CMS header menu — the ThemeHeaderProps prop, passed through. */
  headerMenu?: ReadonlyArray<SiteMenuItem>;
  /** Strip start items (wave J1) — owner links (e.g. brands) shown
   *  as chips above the category list, mirroring the strip start. */
  stripStartItems?: ReadonlyArray<StripStartItem>;
  /** Public category tree roots — the ThemeHeaderProps prop. */
  categories?: ReadonlyArray<PublicCategoryNode>;
  /** Footer slot: themes render the language switcher here. */
  footer?: ReactNode;
  /** Dress the hamburger trigger in the theme's voice. */
  triggerClassName?: string;
  /** Dress the sliding panel (surface, radius, width). */
  panelClassName?: string;
  /** Dress the overlay. */
  overlayClassName?: string;
}

/** Staggered row entrance; delay capped so long lists never crawl. */
const rise = (index: number): CSSProperties => ({
  animationDelay: `${Math.min(index, 10) * 28}ms`,
});

function CountBadge({ count, digits }: { count: number; digits: (s: string) => string }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary-strong px-1 text-[11px] font-bold leading-none text-primary-foreground shadow-sm">
      {digits(count > 99 ? "99+" : String(count))}
    </span>
  );
}

export function MobileMenuDrawer({
  brandName: brandNameProp,
  logoUrl,
  tagline,
  headerMenu,
  stripStartItems,
  categories,
  footer,
  triggerClassName = "",
  panelClassName = "",
  overlayClassName = "",
}: MobileMenuDrawerProps) {
  const { locale, t } = useLocale();
  const digits = useDigitText();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [cartCount, setCartCount] = useState(0);
  const [wishlistCount, setWishlistCount] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  const close = useCallback(() => setOpen(false), []);

  // CMS menu labels are owner content with their own {bn, en} fields —
  // SiteHeader's picking rule, verbatim.
  const menuLabel = (item: { labelBn: string; labelEn: string }) =>
    locale === "en" && item.labelEn ? item.labelEn : item.labelBn;
  const navItems: ReadonlyArray<SiteMenuItem> =
    headerMenu && headerMenu.length > 0 ? headerMenu : DEFAULT_HEADER_MENU;

  /* Panels never survive a navigation (SiteHeader/MobileNav rule). */
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  /* Quick-action badges — the headers' exact guest data path
     (localStorage cart + wishlist), refreshed on the same events.
     Mount-only, so SSR/first paint renders no badges. */
  useEffect(() => {
    function refresh() {
      const cart = loadGuestCart();
      setCartCount(cart ? cartItemCount(cart) : 0);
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

  /* While open: Escape closes, body scroll locks, focus starts on
     the close button, Tab stays inside the panel, and closing
     returns focus to the trigger. */
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      triggerRef.current?.focus();
    };
  }, [open ]);

  const isActive = (href: string) => {
    if (!href.startsWith("/")) return false;
    const path = href.split(/[?#]/)[0];
    return path === pathname;
  };

  const quickActions: ReadonlyArray<{
    href: string;
    label: string;
    icon: IconName;
    badge?: number;
  }> = [
    { href: "/track", label: t.trackOrderShort, icon: "package" },
    { href: "/wishlist", label: t.wishlist, icon: "heart", badge: wishlistCount },
    { href: "/cart", label: t.cart, icon: "cart", badge: cartCount },
    { href: "/account", label: t.account, icon: "user" },
  ];

  const initial = brandName.trim().charAt(0).toUpperCase() || "•";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t.menu}
        className={`focus-ring flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-text-main transition hover:bg-surface-2 lg:hidden ${triggerClassName}`}
      >
        <Icon name="menu" size={22} />
      </button>

      {open
        ? createPortal(
            <div
              className={`anim-fade-in fixed inset-0 z-[70] bg-overlay/55 backdrop-blur-md lg:hidden ${overlayClassName}`}
          onClick={close}
        >
          <aside
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.menu}
            className={`anim-drawer-in-left absolute left-0 top-0 flex h-[100dvh] max-h-full w-[88vw] max-w-[340px] flex-col overflow-hidden rounded-r-[28px] bg-card shadow-2xl ${panelClassName}`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Brand zone — theme soft gradient, dark-safe via tokens. */}
            <div className="brand-soft-gradient relative shrink-0 px-5 pb-5 pt-[max(1.25rem,env(safe-area-inset-top))]">
              <div className="flex items-start gap-3">
                {logoUrl ? (
                  <span className="flex h-12 max-w-[150px] shrink-0 items-center rounded-2xl bg-card px-2.5 shadow-sm ring-1 ring-border/60">
                    {/* eslint-disable-next-line @next/next/no-img-element -- arbitrary merchant logo host */}
                    <img
                      src={logoUrl}
                      alt={brandName}
                      className="max-h-9 w-auto max-w-[130px] object-contain"
                    />
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className="brand-gradient flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl font-display text-xl font-bold text-primary-foreground shadow-sm"
                  >
                    {initial}
                  </span>
                )}
                <div className="min-w-0 flex-1 pt-0.5">
                  <p className="truncate font-display text-[17px] font-bold leading-tight text-text-main">
                    {brandName}
                  </p>
                  {tagline?.trim() ? (
                    <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-text-muted">
                      {tagline.trim()}
                    </p>
                  ) : null}
                </div>
                <button
                  ref={closeRef}
                  type="button"
                  onClick={close}
                  aria-label={t.close}
                  className="focus-ring -mr-1.5 flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-card/90 text-text-muted shadow-sm ring-1 ring-border/60 transition hover:text-text-main"
                >
                  <Icon name="x" size={20} />
                </button>
              </div>

              {/* Quick actions */}
              <div className="mt-4 grid grid-cols-4 gap-2">
                {quickActions.map((a, i) => (
                  <Link
                    key={a.href}
                    href={a.href}
                    style={rise(i)}
                    aria-current={isActive(a.href) ? "page" : undefined}
                    className={`anim-fade-in focus-ring flex min-h-[88px] flex-col items-center justify-center gap-1.5 rounded-2xl px-1 py-2.5 text-center shadow-sm ring-1 transition active:scale-[0.97] ${
                      isActive(a.href)
                        ? "bg-secondary ring-primary/40"
                        : "bg-card/90 ring-border/60 hover:bg-card"
                    }`}
                  >
                    <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-secondary text-primary-strong">
                      <Icon name={a.icon} size={19} />
                      {a.badge !== undefined ? (
                        <CountBadge count={a.badge} digits={digits} />
                      ) : null}
                    </span>
                    <span className="w-full text-[10.5px] font-semibold leading-[1.3] text-text-main">
                      {a.label}
                    </span>
                  </Link>
                ))}
              </div>
            </div>

            <nav
              aria-label={t.menu}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-safe-floor pt-3"
            >
              {/* Prominent shop entry */}
              <Link
                href="/shop"
                style={rise(2)}
                aria-current={isActive("/shop") ? "page" : undefined}
                className="anim-fade-in brand-gradient focus-ring flex min-h-[52px] items-center gap-3 rounded-2xl px-4 text-[15px] font-bold text-primary-foreground shadow-sm transition active:scale-[0.99]"
              >
                <Icon name="shop" size={20} />
                <span className="min-w-0 flex-1 truncate">{t.allProducts}</span>
                <Icon name="arrow-right" size={18} className="shrink-0 opacity-90" />
              </Link>

              {/* Strip start items (wave J1): owner brand/custom
                  links as chips before the category list. */}
              {(stripStartItems ?? []).length > 0 ? (
                <div className="flex flex-wrap gap-2 px-1 pt-3">
                  {(stripStartItems ?? []).map((item) => {
                    const external = /^https?:\/\//.test(item.href);
                    return (
                      <Link
                        key={item.id}
                        href={item.href}
                        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                        className="anim-fade-in focus-ring flex min-h-[44px] items-center whitespace-nowrap rounded-full bg-secondary px-4 text-sm font-semibold text-secondary-foreground shadow-sm ring-1 ring-primary/30 transition active:scale-[0.98]"
                      >
                        {menuLabel(item)}
                      </Link>
                    );
                  })}
                </div>
              ) : null}

              {/* Category tree */}
              {categories === undefined || categories.length > 0 ? (
                <>
                  <h3 className="px-2 pb-1.5 pt-5 text-xs font-bold uppercase tracking-wide text-text-subtle">
                    {t.categories}
                  </h3>
                  <div className="flex flex-col gap-0.5">
                    {categories === undefined ? (
                      <p className="px-2 py-2 text-sm text-text-subtle">{t.loading}</p>
                    ) : (
                      categories.map((c, i) => {
                        const name = c.name[locale] || c.name.bn;
                        return (
                          <div key={c.slug}>
                            <Link
                              href={`/shop?category=${c.slug}`}
                              style={rise(i + 3)}
                              className="anim-fade-in focus-ring group flex min-h-[52px] items-center gap-3 rounded-2xl px-2 py-1.5 transition hover:bg-surface-2 active:bg-surface-2"
                            >
                              {c.imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element -- merchant category image host
                                <img
                                  src={c.imageUrl}
                                  alt=""
                                  loading="lazy"
                                  className="h-10 w-10 shrink-0 rounded-xl object-cover ring-1 ring-border/60"
                                />
                              ) : (
                                <span
                                  aria-hidden="true"
                                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary font-display text-[15px] font-bold text-primary-strong"
                                >
                                  {name.trim().charAt(0).toUpperCase() || "•"}
                                </span>
                              )}
                              <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-text-main">
                                {name}
                              </span>
                              {c.productCount > 0 ? (
                                <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-text-muted">
                                  {digits(String(c.productCount))}
                                </span>
                              ) : null}
                              <Icon
                                name="chevron-right"
                                size={16}
                                className="shrink-0 text-text-subtle transition group-hover:translate-x-0.5 group-hover:text-primary-strong"
                              />
                            </Link>
                            {c.children.map((child) => (
                              <Link
                                key={child.slug}
                                href={`/shop?category=${child.slug}`}
                                className="focus-ring flex min-h-[44px] items-center gap-3 rounded-2xl py-1 pl-[52px] pr-2 text-sm text-text-muted transition hover:bg-surface-2 hover:text-text-main"
                              >
                                <span
                                  aria-hidden="true"
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary/50"
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {child.name[locale] || child.name.bn}
                                </span>
                                <Icon
                                  name="chevron-right"
                                  size={14}
                                  className="shrink-0 text-text-subtle"
                                />
                              </Link>
                            ))}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              ) : null}

              {/* CMS menu — clean secondary list */}
              <h3 className="px-2 pb-1.5 pt-5 text-xs font-bold uppercase tracking-wide text-text-subtle">
                {t.menu}
              </h3>
              <div className="flex flex-col gap-0.5 pb-2">
                {navItems.map((item) => (
                  <div key={item.id}>
                    <Link
                      href={item.href}
                      aria-current={isActive(item.href) ? "page" : undefined}
                      className={`focus-ring flex min-h-[48px] items-center gap-3 rounded-2xl px-3 text-[15px] transition hover:bg-surface-2 ${
                        isActive(item.href)
                          ? "bg-secondary font-semibold text-primary-strong"
                          : "font-medium text-text-main"
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{menuLabel(item)}</span>
                      <Icon
                        name="chevron-right"
                        size={16}
                        className="shrink-0 text-text-subtle"
                      />
                    </Link>
                    {item.children.map((child) => (
                      <Link
                        key={child.id}
                        href={child.href}
                        aria-current={isActive(child.href) ? "page" : undefined}
                        className={`focus-ring flex min-h-[44px] items-center gap-3 rounded-2xl py-1 pl-8 pr-3 text-sm transition hover:bg-surface-2 ${
                          isActive(child.href)
                            ? "font-semibold text-primary-strong"
                            : "text-text-muted hover:text-text-main"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary/50"
                        />
                        <span className="min-w-0 flex-1 truncate">{menuLabel(child)}</span>
                      </Link>
                    ))}
                  </div>
                ))}
              </div>
            </nav>

            {footer ? (
              <div className="shrink-0 border-t border-border/70 bg-surface-2/60 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                <p className="pb-2 text-xs font-bold uppercase tracking-wide text-text-subtle">
                  {t.language}
                </p>
                {footer}
              </div>
            ) : null}
            </aside>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
