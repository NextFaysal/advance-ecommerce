/**
 * BrandMark — the shared brand visual for storefront surfaces
 * (brand experience wave, 2026-12-09): the brand's REAL logo image
 * when Admin → Brands recorded one (Brand.logoUrl), otherwise a
 * designed monogram tile — the brand name's own initials in the
 * theme's surface tokens. A logo is NEVER drawn or imitated: a
 * brand without a recorded logo gets typography, not artwork.
 *
 * Presentational only (no hooks), so server pages (brand landing,
 * /brands index) and client islands (theme home rails) share it.
 */

/** Up to two initials from the brand's own name: the first letters
 *  of the first two words, or the first two letters of a one-word
 *  name. Grapheme-safe (Array.from) so non-Latin names don't split
 *  a surrogate pair. */
export function brandInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = Array.from(words[0]!);
  if (words.length === 1) return first.slice(0, 2).join("").toUpperCase();
  const second = Array.from(words[1]!);
  return `${first[0] ?? ""}${second[0] ?? ""}`.toUpperCase();
}

export function BrandMark({
  name,
  logoUrl,
  className,
  imgClassName,
}: {
  name: string;
  logoUrl: string | null;
  /** Box sizing/rounding from the caller (e.g. "h-14 w-14 rounded-xl"). */
  className?: string;
  imgClassName?: string;
}) {
  if (logoUrl) {
    return (
      <span
        className={`flex shrink-0 items-center justify-center overflow-hidden bg-card ring-1 ring-border ${className ?? ""}`}
      >
        {/* Merchant-supplied logo (Admin → Brands). Plain img, like
            the admin list preview — logo hosts are arbitrary, so the
            next/image remote allowlist must not gate them. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logoUrl}
          alt=""
          loading="lazy"
          className={`h-full w-full object-contain p-1.5 ${imgClassName ?? ""}`}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 select-none items-center justify-center bg-surface-2 font-display font-extrabold tracking-wide text-text-main ring-1 ring-border ${className ?? ""}`}
    >
      {brandInitials(name)}
    </span>
  );
}
