"use client";

/**
 * Circuit PDP gallery (doc 27 T-D) — client island: a vertical
 * thumbnail rail (active thumb = orange border) beside a large
 * bordered main image with prev/next arrows. On small screens the
 * rail moves under the stage as a horizontal strip.
 *
 * Presentation only: the images are the product's own public image
 * list, passed in as serialisable props by the server composition.
 * With no catalog imagery it renders our monitor-outline
 * placeholder — never a broken image.
 *
 * Doc 32 P2: the rail anatomy stays this package's own, but stage
 * and thumbs now render through the shared StoreImage — the first
 * stage image gets next/image priority (the PDP's LCP element),
 * the square aspect is the preset contract (zero CLS), and alt
 * text resolves from the catalog alt fields exactly as the
 * hand-rolled <img> did. Images render through the token-driven
 * StoreImage frame, so the stage follows the package's authored
 * dark token delta like the rest of the composition.
 *
 * Media wave M7: a gallery entry whose URL ends in .mp4/.webm
 * renders as a native <video> stage (poster = the library thumb
 * rendition) with a play-badged poster thumbnail, mirroring
 * GalleryCore; every other entry renders through StoreImage
 * exactly as before.
 */
import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { StoreImage } from "@/storefront-ux/components/StoreImage";
import { isVideoGalleryUrl } from "@/storefront-ux/components/GalleryCore";
import type { MediaVariantSet } from "@/media/variants";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { CIRCUIT_STRINGS } from "./strings";

export interface CircuitGalleryImage {
  url: string;
  altBn: string;
  altEn: string;
  /** Focal point (media wave M1): 0..1 fractions, when resolved. */
  focalX?: number | null;
  focalY?: number | null;
  /** Rendition variants (media wave M2), when resolved. */
  variants?: MediaVariantSet | null;
}

function DevicePlaceholder() {
  return (
    <svg
      width="76"
      height="76"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M9.5 20.5h5M12 16.5v4" />
    </svg>
  );
}


function VideoPlayBadge() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white"
    >
      <svg width="40%" height="40%" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true">
        <path d="M1.5 0.8v6.4L7 4z" />
      </svg>
    </span>
  );
}

export default function CircuitPdpGallery({
  images,
  titleBn,
  titleEn,
}: {
  images: CircuitGalleryImage[];
  titleBn: string;
  titleEn: string;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CIRCUIT_STRINGS);
  const [selected, setSelected] = useState(0);
  const current = images[selected] ?? images[0];

  if (!current) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-xl border border-border bg-muted text-primary/40">
        <DevicePlaceholder />
      </div>
    );
  }

  const go = (dir: 1 | -1) => {
    setSelected((i) => ((i + dir) % images.length + images.length) % images.length);
  };

  return (
    <div className="flex flex-col-reverse gap-3 sm:flex-row">
      {/* Thumbnail rail — horizontal strip on phones, vertical on sm+ */}
      {images.length > 1 ? (
        <div
          className="flex gap-2 overflow-x-auto sm:max-h-[520px] sm:w-[76px] sm:shrink-0 sm:flex-col sm:overflow-y-auto sm:overflow-x-hidden"
          role="tablist"
          aria-label={s.galleryAria}
        >
          {images.map((img, i) => (
            <button
              key={`${img.url}-${i}`}
              type="button"
              role="tab"
              aria-selected={i === selected}
              aria-label={interpolate(s.viewImageAria, { n: i + 1 })}
              onClick={() => setSelected(i)}
              className={`relative h-[68px] w-[68px] shrink-0 overflow-hidden rounded-lg border-2 bg-card transition duration-200 ${
                i === selected
                  ? "border-primary shadow-card"
                  : "border-border opacity-75 hover:border-primary/50 hover:opacity-100"
              }`}
            >
              {isVideoGalleryUrl(img.url) ? (
                <>
                  {img.variants?.thumb?.url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={img.variants.thumb.url}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="block h-full w-full bg-black" />
                  )}
                  <VideoPlayBadge />
                </>
              ) : (
                <StoreImage image={img} alt="" preset="thumb" fillParent />
              )}
            </button>
          ))}
        </div>
      ) : null}

      {/* Main stage */}
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card">
        {isVideoGalleryUrl(current.url) ? (
          <video
            key={current.url}
            src={current.url}
            poster={current.variants?.thumb?.url ?? undefined}
            controls
            preload="metadata"
            aria-label={locale === "en" ? current.altEn || titleEn || titleBn : current.altBn || titleBn}
            className="block aspect-square w-full bg-black object-contain"
          />
        ) : (
          <StoreImage
            key={current.url}
            image={current}
            title={locale === "en" ? titleEn || titleBn : titleBn}
            preset="gallery"
            aspectClassName="aspect-square"
            priority={selected === 0}
          />
        )}
        {images.length > 1 ? (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label={s.prevImage}
              className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-card/95 text-text-main shadow-pop transition hover:bg-card hover:text-primary"
            >
              <Icon name="chevron-right" size={18} className="rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label={s.nextImage}
              className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-card/95 text-text-main shadow-pop transition hover:bg-card hover:text-primary"
            >
              <Icon name="chevron-right" size={18} />
            </button>
            <span
              aria-hidden="true"
              className="absolute bottom-3 right-3 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-white"
            >
              {selected + 1} / {images.length}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}
