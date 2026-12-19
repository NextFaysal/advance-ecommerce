"use client";

/**
 * Bazaar home hero (doc 24 wave T3 / doc 25 wave S4b) — client island.
 *
 * Asymmetric hero: a large rounded carousel banner on the left and
 * a narrow promo banner on the right, in the reference layout's
 * proportions. Both slots are driven by the store's OWN CMS hero
 * slides (Admin → Content): the carousel cycles every slide, the
 * narrow slot shows the second slide. With fewer than two slides the
 * narrow slot degrades to a category promo tile (the first live
 * category); with no slides at all the main slot is our own static
 * promo panel and the narrow slot is the category tile — nothing is
 * ever faked: every image, headline and link comes from CMS data or
 * the live category list passed in as props.
 *
 * Auto-advance pauses on hover/focus and is gated by the package's
 * `heroAutoplay` merchant option (default on; manual navigation —
 * dots and the prev/next arrow buttons — always works). Dot
 * indicators double as the slide picker. All copy is the merchant's
 * CMS copy (or our static fallback lines) — no third-party campaign
 * text or artwork.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import type { Category } from "@/catalog/types";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { useThemeView } from "../theme-view";
import { BAZAAR_STRINGS } from "./strings";
import type { HeroSlide } from "@/cms/site-content-types";
import { StoreImage } from "@/storefront-ux/components/StoreImage";

function SlidePanel({
  slide,
  priority = false,
  headlineAsTitle = false,
}: {
  slide: HeroSlide;
  priority?: boolean;
  /** SEO wave (2026-12-06): the MAIN hero panel's headline is the
   *  page <h1>; side/secondary panels keep a plain span so the home
   *  page carries exactly one H1. */
  headlineAsTitle?: boolean;
}) {
  const HeadlineTag = headlineAsTitle ? ("h1" as const) : ("span" as const);
  /* Responsive layout (Bundle B fix): below sm the copy sits IN FLOW
   * under an in-flow image band, so the panel grows with the CMS
   * copy and no headline/subtext/CTA can ever be clipped or cover
   * the image at 320px. From sm up the original absolute bottom
   * overlay over the full-bleed image is restored. */
  const inner = (
    <>
      {slide.imageUrl ? (
        <span className="relative block aspect-[16/9] w-full shrink-0 overflow-hidden sm:absolute sm:inset-0 sm:aspect-auto">
          <StoreImage
            src={slide.imageUrl}
            alt={slide.headlineBn}
            preset="hero"
            fillParent
            priority={priority}
            sizes="(max-width: 1023px) 100vw, 66vw"
          />
        </span>
      ) : (
        <span aria-hidden="true" className="brand-soft-gradient absolute inset-0" />
      )}
      <span
        aria-hidden="true"
        className={`absolute inset-0 hidden sm:block ${slide.imageUrl ? "bg-gradient-to-t from-black/65 via-black/15 to-transparent" : ""}`}
      />
      <span className="relative block p-5 sm:absolute sm:inset-x-0 sm:bottom-0 sm:p-7">
        <HeadlineTag
          className={`block max-w-lg font-display text-[22px] font-extrabold leading-snug sm:text-3xl ${
            slide.imageUrl ? "text-text-main sm:text-white" : "text-text-main"
          }`}
        >
          {slide.headlineBn}
        </HeadlineTag>
        {slide.subtextBn ? (
          <span
            className={`mt-1.5 block max-w-md text-sm leading-6 ${
              slide.imageUrl ? "text-text-muted sm:text-white/85" : "text-text-muted"
            }`}
          >
            {slide.subtextBn}
          </span>
        ) : null}
        {slide.ctaLabelBn ? (
          <span className="mt-4 inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-bold text-primary-foreground shadow-md transition hover:opacity-90">
            {slide.ctaLabelBn}
          </span>
        ) : null}
      </span>
    </>
  );
  const cls = `relative block h-full w-full overflow-hidden rounded-2xl shadow-card sm:min-h-[320px] ${
    slide.imageUrl ? "bg-card" : ""
  }`;
  return slide.ctaHref ? (
    <Link href={slide.ctaHref} className={cls} aria-label={slide.headlineBn}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

/** Static fallback panel — our own copy, shown only while the store
 *  has no active CMS hero slides. */
function StaticPanel() {
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  return (
    <div className="brand-soft-gradient relative block h-full w-full overflow-hidden rounded-2xl shadow-card sm:min-h-[320px]">
      <span aria-hidden="true" className="absolute -right-10 -top-10 h-44 w-44 rounded-full bg-primary/10" />
      <span aria-hidden="true" className="absolute -bottom-14 -left-8 h-52 w-52 rounded-full bg-primary/5" />
      {/* In-flow on mobile (panel grows with the copy — nothing can
          clip); absolute bottom overlay from sm up. */}
      <span className="relative block p-5 sm:absolute sm:inset-x-0 sm:bottom-0 sm:p-7">
        <h1 className="block max-w-lg font-display text-[22px] font-extrabold leading-snug text-text-main sm:text-3xl">
          {s.heroStaticHeadline}
        </h1>
        <span className="mt-1.5 block max-w-md text-sm leading-6 text-text-muted">
          {s.heroStaticSubtext}
        </span>
        <Link
          href="/shop"
          className="mt-4 inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-bold text-primary-foreground shadow-md transition hover:opacity-90"
        >
          {s.startShopping}
        </Link>
      </span>
    </div>
  );
}

/** The narrow right-hand slot: second slide, else a category tile. */
function SideSlot({
  slide,
  category,
}: {
  slide: HeroSlide | null;
  category: Category | null;
}) {
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  if (slide) {
    return (
      <div className="relative overflow-hidden rounded-2xl shadow-card lg:min-h-full">
        <SlidePanel slide={slide} />
      </div>
    );
  }
  if (category) {
    return (
      <Link
        href={`/shop?category=${category.slug}`}
        className={`group relative block overflow-hidden rounded-2xl shadow-card lg:min-h-full ${
          category.imageUrl ? "bg-card" : "brand-soft-gradient"
        }`}
        aria-label={category.name[locale] || category.name.bn}
      >
        {category.imageUrl ? (
          /* Mobile: the category's real image shows as an in-flow
             band above the name (Bundle B: the side slot's imagery
             was desktop-overlay only); sm+ keeps the full-bleed
             overlay tile. */
          <span className="relative block aspect-[16/9] w-full overflow-hidden sm:absolute sm:inset-0 sm:aspect-auto">
            <StoreImage
              src={category.imageUrl}
              alt={category.name[locale] || category.name.bn}
              preset="hero"
              fillParent
              sizes="(max-width: 1023px) 100vw, 33vw"
              imgClassName="transition duration-300 group-hover:scale-[1.04]"
            />
          </span>
        ) : (
          <span aria-hidden="true" className="brand-soft-gradient absolute inset-0" />
        )}
        {/* S4 fix: the photo scrim + white text apply ONLY over a
            real image (Neel's pattern). An imageless category is a
            deliberate text tile — dark text on the soft gradient —
            never a fake photo placeholder. The scrim/white text now
            start at sm, where the image is full-bleed again; on
            mobile the copy sits under the image band in dark text. */}
        <span
          aria-hidden="true"
          className={`absolute inset-0 hidden sm:block ${category.imageUrl ? "bg-gradient-to-t from-black/60 via-black/10 to-transparent" : ""}`}
        />
        <span className="relative block p-4 sm:absolute sm:inset-x-0 sm:bottom-0">
          <span
            className={`block font-display text-lg font-extrabold leading-snug ${
              category.imageUrl ? "text-text-main sm:text-white" : "text-text-main"
            }`}
          >
            {category.name[locale] || category.name.bn}
          </span>
          <span className={`mt-0.5 block text-xs ${category.imageUrl ? "text-text-muted sm:text-white/85" : "text-text-muted"}`}>
            {interpolate(s.heroCategoryCountLine, { count: category.productCount })}
          </span>
        </span>
      </Link>
    );
  }
  return (
    <Link
      href="/shop"
      className="brand-soft-gradient group relative block min-h-[160px] overflow-hidden rounded-2xl shadow-card lg:min-h-full"
    >
      <span className="absolute inset-x-0 bottom-0 block p-4">
        <span className="block font-display text-lg font-extrabold leading-snug text-text-main">
          {s.allCategories}
        </span>
        <span className="mt-0.5 block text-xs text-text-muted">{s.allCategoriesSub}</span>
      </span>
    </Link>
  );
}

export default function BazaarHomeHero({
  /* locale for section aria labels */
  slides,
  firstCategory,
}: {
  slides: HeroSlide[];
  firstCategory: Category | null;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const themeView = useThemeView();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  // Merchant option (default on): off = no interval at all; the
  // dots and arrow buttons keep manual navigation working.
  const autoplay = themeView.options.heroAutoplay !== false;

  const goTo = useCallback(
    (i: number) => {
      if (slides.length === 0) return;
      setIndex(((i % slides.length) + slides.length) % slides.length);
    },
    [slides.length],
  );

  useEffect(() => {
    if (!autoplay || paused || slides.length < 2) return;
    timer.current = setInterval(() => {
      setIndex((i) => (i + 1) % slides.length);
    }, 6000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [autoplay, paused, slides.length]);

  const sideSlide = slides.length >= 2 ? slides[1]! : null;

  return (
    <section
      aria-label={s.highlightsAria}
      className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="relative min-w-0">
        {slides.length > 0 ? (
          <SlidePanel slide={slides[index]!} priority={index === 0} headlineAsTitle />
        ) : (
          <StaticPanel />
        )}
        {slides.length > 1 ? (
          <>
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              aria-label={s.prevBannerAria}
              className="absolute left-3 top-[calc((100vw-2rem)*9/32)] z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90 sm:top-1/2"
            >
              <Icon name="chevron-right" size={18} className="rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              aria-label={s.nextBannerAria}
              className="absolute right-3 top-[calc((100vw-2rem)*9/32)] z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90 sm:top-1/2"
            >
              <Icon name="chevron-right" size={18} />
            </button>
          </>
        ) : null}
        {slides.length > 1 ? (
          <div className="absolute right-5 top-4 flex items-center gap-1.5 sm:bottom-4 sm:top-auto" role="tablist" aria-label={s.bannerPickerAria}>
            {slides.map((slide, i) => (
              <button
                key={slide.id}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={interpolate(s.bannerNumberAria, { n: i + 1 })}
                onClick={() => goTo(i)}
                className="flex h-11 w-8 items-center justify-center"
              >
                <span
                  aria-hidden="true"
                  className={`h-2 rounded-full transition-all duration-300 ${
                    i === index ? "w-6 bg-primary" : "w-2 bg-white/70 shadow-sm"
                  }`}
                />
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <SideSlot slide={sideSlide} category={firstCategory} />
    </section>
  );
}
