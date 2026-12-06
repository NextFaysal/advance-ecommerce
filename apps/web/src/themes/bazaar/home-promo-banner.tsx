/**
 * Bazaar full-width promo banner — the home composition's banner
 * strip (extracted from home-sections.tsx so the package keeps its
 * one-file-per-section pattern).
 *
 * Content is the store's OWN third CMS hero slide, passed in by
 * the server composition: image, headline, subtext, CTA label and
 * link all come from Admin → Content data. The composition only
 * mounts this when a third slide exists — nothing is rendered (or
 * faked) otherwise.
 */
import Link from "next/link";
import type { HeroSlide } from "@/cms/site-content-types";
import { StoreImage } from "@/storefront-ux/components/StoreImage";

export default function BazaarHomePromoBanner({ slide }: { slide: HeroSlide }) {
  return (
    <section className="mt-12" aria-label={slide.headlineBn}>
      <Link
        href={slide.ctaHref || "/shop"}
        className="relative block min-h-[160px] overflow-hidden rounded-2xl shadow-card sm:min-h-[200px]"
      >
        {slide.imageUrl ? (
          <StoreImage
            src={slide.imageUrl}
            alt={slide.headlineBn}
            preset="hero"
            fillParent
          />
        ) : (
          <span aria-hidden="true" className="brand-soft-gradient absolute inset-0" />
        )}
        <span
          aria-hidden="true"
          className={`absolute inset-0 ${slide.imageUrl ? "bg-gradient-to-r from-black/55 via-black/15 to-transparent" : ""}`}
        />
        <span className="absolute inset-y-0 left-0 flex max-w-lg flex-col justify-center p-5 sm:p-8">
          <span
            className={`font-display text-xl font-extrabold leading-snug sm:text-2xl ${
              slide.imageUrl ? "text-white" : "text-text-main"
            }`}
          >
            {slide.headlineBn}
          </span>
          {slide.subtextBn ? (
            <span
              className={`mt-1 text-sm leading-6 ${slide.imageUrl ? "text-white/85" : "text-text-muted"}`}
            >
              {slide.subtextBn}
            </span>
          ) : null}
          {slide.ctaLabelBn ? (
            <span className="mt-3 inline-flex h-11 w-fit items-center rounded-md bg-primary px-4 text-sm font-bold text-white shadow-md">
              {slide.ctaLabelBn}
            </span>
          ) : null}
        </span>
      </Link>
    </section>
  );
}
