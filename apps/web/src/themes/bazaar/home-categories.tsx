"use client";

/**
 * Bazaar "Featured Categories" (doc 24 wave T3 / doc 25 wave S4b) —
 * client island: rounded-square white tiles with orange circular
 * arrow buttons, under a centred heading (the reference layout's
 * category carousel anatomy). Layout: a 4-column grid on phones
 * (Bundle B — a snap rail sliced the third tile at 320px), the
 * horizontally scrollable snap rail from sm up.
 *
 * Tiles carry the category's OWN image when the catalog has one;
 * otherwise a warm initial tile of our own — a coloured rounded
 * square with the category's first letter. No third-party
 * illustration is used or imitated.
 */
import { useRef } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { useDigitText } from "@/components/ui/numerals";
import type { Category } from "@/catalog/types";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { BAZAAR_STRINGS } from "./strings";
import { StoreImage } from "@/storefront-ux/components/StoreImage";
import { RAIL_FADE_CLASS } from "@/storefront-ux/responsive";

/* Tile tints for image-less categories — derived from the theme
   tokens so a merchant colour change re-tints the tiles too
   (full dynamic colour, 2026-12-19). */
const TILE_TINTS: ReadonlyArray<string> = [
  "bg-primary/15 text-primary",
  "bg-success/15 text-success",
  "bg-accent/20 text-accent-foreground",
  "bg-destructive/10 text-destructive",
  "bg-info/10 text-info",
  "bg-warning/15 text-warning",
];

export default function BazaarHomeCategories({
  categories,
}: {
  categories: Category[];
}) {
  const digits = useDigitText();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);
  const trackRef = useRef<HTMLDivElement>(null);

  if (categories.length === 0) return null;

  const scrollBy = (dir: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({ left: dir * Math.round(track.clientWidth * 0.8), behavior: "smooth" });
  };

  return (
    <section className="mt-10" aria-label={s.featuredCategoriesAria}>
      <div className="relative flex items-center justify-center">
        <h2 className="text-center font-display text-xl font-extrabold text-text-main sm:text-2xl">
          {s.featuredCategories}
        </h2>
        <div className="absolute right-0 hidden gap-2 sm:flex">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label={s.prevCategoriesAria}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90"
          >
            <Icon name="chevron-right" size={18} className="rotate-180" />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label={s.nextCategoriesAria}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90"
          >
            <Icon name="chevron-right" size={18} />
          </button>
        </div>
      </div>

      {/* Bundle B fix: below sm this is a 4-column grid (every tile
          fully visible, nothing sliced mid-tile by a snap rail);
          from sm up it is the original snap rail. Labels wrap to
          two lines instead of truncating — "Beauty & Care" /
          "Home & Living" (and their Bangla equivalents) never clip
          at any width. */}
      <div
        ref={trackRef}
        className={`scrollbar-none -mx-4 mt-5 grid grid-cols-4 gap-2.5 px-4 pb-1 sm:mx-0 sm:flex sm:snap-x sm:gap-3 sm:overflow-x-auto sm:px-1 ${RAIL_FADE_CLASS}`}
      >
        {categories.map((c, i) => (
          <Link
            key={c.slug}
            href={`/shop?category=${c.slug}`}
            className="group min-w-0 rounded-lg border border-border bg-card p-2 shadow-card transition duration-200 hover:shadow-lift sm:min-w-[104px] sm:flex-1 sm:snap-start sm:p-2.5"
          >
            {c.imageUrl ? (
              <StoreImage
                src={c.imageUrl}
                alt={c.name[locale] || c.name.bn}
                preset="thumb"
                className="rounded-md"
                imgClassName="transition duration-300 group-hover:scale-[1.05]"
              />
            ) : (
              <span
                aria-hidden="true"
                className={`flex aspect-square items-center justify-center rounded-md text-3xl font-extrabold ${TILE_TINTS[i % TILE_TINTS.length]}`}
              >
                {(c.name[locale] || c.name.bn).charAt(0)}
              </span>
            )}
            <span className="mt-2 line-clamp-2 block min-h-[2.6em] break-words text-center text-[11px] font-bold leading-tight text-text-main [overflow-wrap:anywhere] sm:text-[13px] sm:leading-snug">
              {c.name[locale] || c.name.bn}
            </span>
            <span className="block break-words text-center text-[10px] leading-tight text-text-subtle sm:text-[11px]">
              {digits(interpolate(s.productCountLine, { count: c.productCount }))}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
