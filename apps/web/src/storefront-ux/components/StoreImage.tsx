"use client";

/**
 * StoreImage — the shared storefront image component (doc 32 P1).
 *
 * One wrapper over next/image for every single-page surface, so the
 * §5 discipline (named size presets, mandatory aspect ratio → zero
 * CLS from images, priority only where the caller says so) is
 * enforced in one place instead of per theme file. It accepts the
 * catalog image shape ({ url, altBn, altEn } — src/catalog/types
 * ProductImage) and resolves the alt text exactly the way the doc-30
 * sweep taught the themes to: an explicit `locale` prop wins,
 * otherwise the LocaleProvider context (this component is a client
 * island, so server compositions can render it directly); the alt
 * itself is `altEn || altBn` in English, `altBn` in Bangla, falling
 * back to the product `title` when both are empty.
 *
 * Escape hatch: `plain` renders a plain <img> inside the identical
 * aspect wrapper — for contexts where the Next image optimizer
 * cannot go (unconfigured remote hosts, blob:/data: previews). The
 * layout contract (aspect box, sizes, loading) is the same either
 * way, so swapping modes never shifts a page.
 *
 * Presentation only: no fetching, no state. Copy never lives here —
 * alt text arrives as data (catalog fields or the `alt` override).
 */
import Image, { type ImageLoader } from "next/image";
import type { ReactNode } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import type { Locale } from "@/i18n/locale";
import {
  buildVariantSrcSet,
  pickVariantUrl,
  sortedVariantEntries,
  type MediaVariantSet,
} from "@/media/variants";

/** The catalog image shape (structural subset of ProductImage). */
export interface StoreImageSource {
  url: string;
  altBn: string;
  altEn: string;
  /** Focal point (media wave M1): 0..1 fractions, when the catalog
   *  layer resolved them from the media library. */
  focalX?: number | null;
  focalY?: number | null;
  /** Rendition variants (media wave M2): pre-generated WebP copies
   *  (thumb/medium/large) resolved from the media library. When
   *  present, renders serve those CDN files directly instead of
   *  routing the original through the Next image optimizer. */
  variants?: MediaVariantSet | null;
}

/**
 * A next/image loader that serves the pre-generated media-library
 * renditions (media wave M2): each width next/image asks for is
 * mapped to the closest rendition file (pickVariantUrl), falling
 * back to the original URL. Returns undefined when the image has
 * no usable renditions, so callers can pass the result straight to
 * the `loader` prop and keep the default optimizer path otherwise.
 * Shared by StoreImage and the theme product cards, which render
 * next/image directly (same pattern as focalObjectPosition).
 */
export function variantImageLoader(
  variants: MediaVariantSet | null | undefined,
  fallbackUrl: string,
): ImageLoader | undefined {
  if (!variants || sortedVariantEntries(variants).length === 0) return undefined;
  return ({ width }: { width: number }) => pickVariantUrl(variants, width, fallbackUrl);
}

/**
 * CSS object-position for a focal point, or undefined when there is
 * no usable point (both fractions must be numbers inside 0..1).
 * Shared by StoreImage and the theme product cards, which render
 * next/image directly.
 */
export function focalObjectPosition(image?: {
  focalX?: number | null;
  focalY?: number | null;
} | null): string | undefined {
  if (!image) return undefined;
  const { focalX, focalY } = image;
  if (
    typeof focalX !== "number" ||
    typeof focalY !== "number" ||
    !Number.isFinite(focalX) ||
    !Number.isFinite(focalY) ||
    focalX < 0 ||
    focalX > 1 ||
    focalY < 0 ||
    focalY > 1
  ) {
    return undefined;
  }
  return `${Math.round(focalX * 1000) / 10}% ${Math.round(focalY * 1000) / 10}%`;
}

export type StoreImagePreset = "card" | "gallery" | "thumb" | "hero" | "square";

/**
 * Named presets: the aspect box (CLS contract) + the `sizes` the
 * optimizer is told to generate for. Callers pick a context, never
 * raw numbers — new contexts get a new preset here, once.
 */
export const STORE_IMAGE_PRESETS: Record<
  StoreImagePreset,
  { aspectClassName: string; sizes: string; quality?: number }
> = {
  /* Product cards in shop/search/home grids (portrait 4:5). */
  card: {
    aspectClassName: "aspect-[4/5]",
    sizes: "(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw",
    // Perf wave (2026-12-06): cards/thumbs encode at quality 70 —
    // visually indistinguishable at grid sizes, meaningfully smaller
    // than the optimizer default (75) across a whole rail of cards.
    quality: 70,
  },
  /* PDP stage — the money page's LCP element. */
  gallery: {
    aspectClassName: "aspect-[4/5]",
    sizes: "(max-width: 1024px) 100vw, 50vw",
  },
  /* Gallery thumbs, drawer/cart thumbs, mini-cards. */
  thumb: {
    aspectClassName: "aspect-square",
    sizes: "160px",
    quality: 70,
  },
  /* Full-width page heroes / banners. */
  hero: {
    aspectClassName: "aspect-[16/9]",
    sizes: "100vw",
  },
  /* Square tiles (category tiles, suggestion cards). */
  square: {
    aspectClassName: "aspect-square",
    sizes: "(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw",
  },
};

function BagMark() {
  return (
    <svg
      width="56"
      height="56"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 8h14l-1.2 12.1a1.5 1.5 0 0 1-1.5 1.4H7.7a1.5 1.5 0 0 1-1.5-1.4L5 8Z" />
      <path d="M8.5 10.5V6.8a3.5 3.5 0 0 1 7 0v3.7" />
    </svg>
  );
}

export function StoreImage({
  image,
  src,
  alt,
  title,
  preset = "card",
  locale: localeProp,
  priority = false,
  plain = false,
  fillParent = false,
  aspectClassName,
  sizes,
  fit = "cover",
  className = "",
  imgClassName = "",
  fallback,
}: {
  /** Catalog-shaped image (preferred). */
  image?: StoreImageSource | null;
  /** Raw URL form, when there is no catalog image record. */
  src?: string | null;
  /** Explicit alt — overrides the catalog alt fields entirely. */
  alt?: string;
  /** Fallback alt when the catalog alt fields are empty (product title). */
  title?: string;
  preset?: StoreImagePreset;
  /** Explicit locale for alt selection; defaults to the visitor's. */
  locale?: Locale;
  /** LCP discipline: only the PDP's first gallery image passes this. */
  priority?: boolean;
  /** Escape hatch: plain <img> in the same aspect wrapper. */
  plain?: boolean;
  /** Fill a positioned parent (gallery slides) instead of owning an aspect box. */
  fillParent?: boolean;
  aspectClassName?: string;
  sizes?: string;
  fit?: "cover" | "contain";
  className?: string;
  imgClassName?: string;
  /** Placeholder rendered when there is no image at all. */
  fallback?: ReactNode;
}) {
  const { locale: contextLocale } = useLocale();
  const locale = localeProp ?? contextLocale;

  const url = image?.url ?? src ?? null;
  const resolvedAlt =
    alt ??
    (image
      ? (locale === "en" ? image.altEn || image.altBn : image.altBn) || title || ""
      : title ?? "");

  const presetDef = STORE_IMAGE_PRESETS[preset];
  const wrapperClassName = fillParent
    ? `absolute inset-0 block overflow-hidden ${className}`
    : `relative block overflow-hidden ${aspectClassName ?? presetDef.aspectClassName} ${className}`;

  if (!url) {
    return (
      <span
        className={`${wrapperClassName} flex items-center justify-center bg-surface-2 text-brand-300`}
        aria-hidden="true"
      >
        {fallback ?? <BagMark />}
      </span>
    );
  }

  const fitClass = fit === "cover" ? "object-cover" : "object-contain";
  // Focal point only matters when the image is actually cropped.
  const focalPosition = fit === "cover" ? focalObjectPosition(image) : undefined;
  const focalStyle = focalPosition ? { objectPosition: focalPosition } : undefined;

  if (plain) {
    return (
      <span className={wrapperClassName}>
        {/* Plain mode is the documented escape hatch (see header).
            With library renditions it carries a real srcset over
            the variant files (media wave M2); sizes mirrors the
            preset so the browser picks by the same layout rules. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          srcSet={buildVariantSrcSet(image?.variants)}
          sizes={buildVariantSrcSet(image?.variants) ? (sizes ?? presetDef.sizes) : undefined}
          alt={resolvedAlt}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : undefined}
          style={focalStyle}
          className={`h-full w-full ${fitClass} ${imgClassName}`}
        />
      </span>
    );
  }

  return (
    <span className={wrapperClassName}>
      <Image
        src={url}
        alt={resolvedAlt}
        fill
        sizes={sizes ?? presetDef.sizes}
        quality={presetDef.quality}
        priority={priority}
        fetchPriority={priority ? "high" : undefined}
        loader={variantImageLoader(image?.variants, url)}
        style={focalStyle}
        className={`${fitClass} ${imgClassName}`}
      />
    </span>
  );
}
