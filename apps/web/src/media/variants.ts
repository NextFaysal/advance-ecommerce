/**
 * Media rendition variants — shared types + pure helpers (media
 * waves W1/M2).
 *
 * A MediaAsset's `variants` Json column maps rendition kind ->
 * { key, url, width }: client-generated WebP copies of the original
 * at capped long edges (thumb 320 / medium 800 / large 1600, wave
 * M2). The library stores the full entry (key included); public
 * catalog payloads carry the slim { url, width } shape.
 *
 * This module is deliberately dependency-free and isomorphic: the
 * server catalog layer parses the Json column with it, the browser
 * upload client types its confirm payload with it, and storefront
 * components build srcset / pick rendition URLs with it. No imports
 * — it must stay safe to pull into any bundle or server path.
 */

export type MediaVariantKind = "thumb" | "medium" | "large";

/** Rendition kinds in ascending size order. */
export const MEDIA_VARIANT_KINDS: readonly MediaVariantKind[] = ["thumb", "medium", "large"];

/** Long-edge cap (px) each rendition is generated at. The RECORDED
 *  width of a rendition is its true pixel width (an image smaller
 *  than the cap is never upscaled), so srcset entries always use
 *  the recorded width, never the cap. */
export const MEDIA_VARIANT_MAX_EDGE: Record<MediaVariantKind, number> = {
  thumb: 320,
  medium: 800,
  large: 1600,
};

export interface MediaVariantEntry {
  /** Storage key — present on library rows; public catalog payloads
   *  strip it (the URL already embeds it). */
  key?: string;
  url: string;
  /** True pixel width of the rendition file. */
  width: number;
}

export type MediaVariantSet = Partial<Record<MediaVariantKind, MediaVariantEntry>>;

function isValidEntry(value: unknown): value is MediaVariantEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as { url?: unknown; width?: unknown; key?: unknown };
  return (
    typeof entry.url === "string" &&
    entry.url !== "" &&
    typeof entry.width === "number" &&
    Number.isInteger(entry.width) &&
    entry.width > 0 &&
    (entry.key === undefined || typeof entry.key === "string")
  );
}

/**
 * Defensively parse a MediaAsset `variants` Json value (or any
 * unknown) into a MediaVariantSet. Unknown kinds and malformed
 * entries are dropped; returns null when nothing usable remains.
 * With `slim: true` the storage keys are stripped (public payloads).
 */
export function parseMediaVariants(value: unknown, options?: { slim?: boolean }): MediaVariantSet | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const out: MediaVariantSet = {};
  for (const kind of MEDIA_VARIANT_KINDS) {
    const entry = raw[kind];
    if (!isValidEntry(entry)) continue;
    out[kind] = options?.slim
      ? { url: entry.url, width: entry.width }
      : entry.key !== undefined
        ? { key: entry.key, url: entry.url, width: entry.width }
        : { url: entry.url, width: entry.width };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Usable entries, ascending by recorded width (kind order breaks
 *  ties deterministically). Empty when the set is null/empty. */
export function sortedVariantEntries(
  variants: MediaVariantSet | null | undefined,
): Array<{ kind: MediaVariantKind; url: string; width: number }> {
  if (!variants) return [];
  const entries: Array<{ kind: MediaVariantKind; url: string; width: number }> = [];
  for (const kind of MEDIA_VARIANT_KINDS) {
    const entry = variants[kind];
    if (entry && typeof entry.url === "string" && entry.url !== "" && entry.width > 0) {
      entries.push({ kind, url: entry.url, width: entry.width });
    }
  }
  return entries.sort((a, b) => a.width - b.width);
}

/**
 * A `srcset` string over the rendition files ("url 320w, url 800w,
 * url 1600w" — recorded widths, ascending, width-deduped), or
 * undefined when the asset has no usable renditions. The original
 * URL is deliberately NOT an entry: callers keep it as the `src`
 * fallback, whose true pixel width the catalog shape does not carry.
 */
export function buildVariantSrcSet(variants: MediaVariantSet | null | undefined): string | undefined {
  const entries = sortedVariantEntries(variants);
  if (entries.length === 0) return undefined;
  const seen = new Set<number>();
  const parts: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.width)) continue;
    seen.add(entry.width);
    parts.push(`${entry.url} ${entry.width}w`);
  }
  return parts.join(", ");
}

/**
 * The rendition URL best matching a target render width: the
 * smallest rendition at least that wide, else the widest rendition
 * when it is at most ~1.5x under the target, else the fallback (the
 * original — upscaling a much smaller rendition would look worse
 * than serving the full file). Returns the fallback unchanged when
 * there are no usable renditions.
 */
export function pickVariantUrl(
  variants: MediaVariantSet | null | undefined,
  targetWidth: number,
  fallback: string,
): string {
  const entries = sortedVariantEntries(variants);
  if (entries.length === 0 || !(targetWidth > 0)) return fallback;
  for (const entry of entries) {
    if (entry.width >= targetWidth) return entry.url;
  }
  const widest = entries[entries.length - 1] as { url: string; width: number };
  return targetWidth <= widest.width * 1.5 ? widest.url : fallback;
}
