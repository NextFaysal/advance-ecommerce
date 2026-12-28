/**
 * Versioned branding asset URLs (wave I1, 2026-12-29).
 *
 * A merchant who replaces their logo at the SAME URL (re-upload
 * overwriting the media object, or a CDN path that never changes)
 * used to keep seeing the old image for hours: the URL string in
 * settings did not change, so browsers/CDNs served their cached
 * copy. Appending ?v=<settings-row version> makes every admin
 * save a new URL, so the next frontend paint fetches fresh bytes.
 *
 * Pure + client-safe. Only settings-sourced logo/favicon URLs go
 * through here — never product/media URLs, whose identity is
 * already content-addressed by their own paths.
 */
export function versionedAssetUrl(url: string, version: string): string {
  const trimmed = url.trim();
  if (!trimmed || !version) return url;
  // Inline / object URLs are already unique per value.
  if (/^(data|blob):/i.test(trimmed)) return url;
  // Split off any fragment so the query lands before it.
  const hashIndex = trimmed.indexOf("#");
  const base = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const fragment = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
  // Already versioned (e.g. a payload that passed through twice).
  if (/[?&]v=/.test(base)) return url;
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}v=${encodeURIComponent(version)}${fragment}`;
}
