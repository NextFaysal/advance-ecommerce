/**
 * Media usage tracking + replace (wave M4) — SERVER side.
 *
 * Admin image fields across the system store a media asset's URL as
 * a plain string (there is no foreign key), so "where is this file
 * used?" can only be answered by SCANNING the known fields. This
 * module is that scanner, plus the replace operation that re-points
 * every known usage from an old asset to a new one.
 *
 * Known sources (each verified against the schema / code):
 *   - ProductImage.url                    → product gallery
 *   - Product.ogImage                     → product OG image
 *   - ProductVariant.imageUrl             → variant image
 *   - Category.imageUrl                   → category image
 *   - Brand.logoUrl                       → brand logo
 *   - Review.images (String[])            → review photos
 *   - Setting branding.logo_url / branding.favicon_url /
 *     seo.default_og_image                → store branding / SEO
 *   - Setting cms.home.hero_slides (Json) → hero slide imageUrl
 *   - LandingPage.sectionsJson envelope   → seo.ogImageUrl +
 *     hero.imageUrl + gallery images[].url + image_banner.imageUrl
 *   - VendorDocument.storageKey           → vendor KYC document
 *     (wave M9; keyed by storageKey, not URL — the one reference
 *     that is not a URL string. It guards deletes of private KYC
 *     assets; replace cannot re-point it and reports it skipped.)
 * Funnel stepsJson stores NO image URLs of its own (offer images
 * resolve live from the catalog; step SEO comes from the linked
 * landing page, which the landing scanner covers).
 *
 * HONEST BOUNDARY: a URL pasted by hand into raw HTML / rich text
 * (product descriptions, CMS HTML) is NOT detected — the drawer
 * copy says so. Detection covers the asset's original URL and its
 * rendition (thumb/medium/large) URLs.
 */
import { prisma } from "@advance-ecommerce/db";

export type MediaUsageKind =
  | "product"
  | "category"
  | "brand"
  | "review"
  | "setting"
  | "heroSlide"
  | "landing"
  | "vendorDocument";

export interface MediaUsage {
  kind: MediaUsageKind;
  /** Id of the entity holding the reference (product/category/…
   *  id; the setting key for settings; the slide id for slides). */
  id: string;
  /** Human label of the entity (product title, category name…). */
  label: string;
  /** Which field holds the URL: gallery | ogImage | variantImage |
   *  image | logo | favicon | photo | hero | banner. */
  field: string;
  /** Which of the asset's URLs matched (original or a rendition). */
  url: string;
  /** Admin page where the reference can be unlinked, when one
   *  exists. */
  href: string | null;
}

/** Minimal asset shape this module needs (structural, so service.ts
 *  and usage.ts stay free of a runtime import cycle). */
export interface MediaAssetRef {
  id: string;
  url: string;
  variants: unknown;
  /** Wave M9: the vendor-document scanner keys on the storage key
   *  (VendorDocument stores no URL). Optional — URL-only callers
   *  (replace's url map) don't need it. */
  storageKey?: string;
}

/** Every public URL an asset answers to: the original plus each
 *  rendition URL recorded in the variants Json. */
export function mediaAssetUrls(asset: MediaAssetRef): string[] {
  const urls = [asset.url];
  if (typeof asset.variants === "object" && asset.variants !== null) {
    for (const variant of Object.values(asset.variants as Record<string, unknown>)) {
      const url = (variant as { url?: unknown } | null)?.url;
      if (typeof url === "string" && url !== "" && !urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

/* ------------------------------------------------------------------ */
/* Scanners — each takes the URL set to look for and returns the     */
/* usages it finds. Queries are equality lookups on the URL value;   */
/* the two Json sources (hero slides, landing pages) are parsed in   */
/* JS because Prisma cannot filter inside their shapes portably.     */
/* ------------------------------------------------------------------ */

type ScanHit = Omit<MediaUsage, "url"> & { url: string };

async function scanProductGallery(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.productImage.findMany({
    where: { url: { in: urls } },
    select: {
      url: true,
      productId: true,
      product: { select: { titleBn: true, titleEn: true } },
    },
  });
  return rows.map((row) => ({
    kind: "product" as const,
    id: row.productId,
    label: row.product.titleBn || row.product.titleEn,
    field: "gallery",
    url: row.url,
    href: `/admin/products/${row.productId}`,
  }));
}

async function scanProductOg(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.product.findMany({
    where: { ogImage: { in: urls } },
    select: { id: true, titleBn: true, titleEn: true, ogImage: true },
  });
  return rows.map((row) => ({
    kind: "product" as const,
    id: row.id,
    label: row.titleBn || row.titleEn,
    field: "ogImage",
    url: row.ogImage as string,
    href: `/admin/products/${row.id}`,
  }));
}

async function scanVariantImages(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.productVariant.findMany({
    where: { imageUrl: { in: urls } },
    select: {
      sku: true,
      imageUrl: true,
      productId: true,
      product: { select: { titleBn: true, titleEn: true } },
    },
  });
  return rows.map((row) => ({
    kind: "product" as const,
    id: row.productId,
    label: `${row.product.titleBn || row.product.titleEn} — ${row.sku}`,
    field: "variantImage",
    url: row.imageUrl as string,
    href: `/admin/products/${row.productId}`,
  }));
}

async function scanCategoryImages(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.category.findMany({
    where: { imageUrl: { in: urls } },
    select: { id: true, nameBn: true, nameEn: true, imageUrl: true },
  });
  return rows.map((row) => ({
    kind: "category" as const,
    id: row.id,
    label: row.nameBn || row.nameEn,
    field: "image",
    url: row.imageUrl as string,
    href: "/admin/categories",
  }));
}

async function scanBrandLogos(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.brand.findMany({
    where: { logoUrl: { in: urls } },
    select: { id: true, name: true, logoUrl: true },
  });
  return rows.map((row) => ({
    kind: "brand" as const,
    id: row.id,
    label: row.name,
    field: "logo",
    url: row.logoUrl as string,
    href: "/admin/brands",
  }));
}

async function scanReviewPhotos(urls: string[]): Promise<ScanHit[]> {
  const wanted = new Set(urls);
  const rows = await prisma.review.findMany({
    where: { images: { hasSome: urls } },
    select: {
      id: true,
      images: true,
      productId: true,
      product: { select: { titleBn: true, titleEn: true } },
    },
  });
  const hits: ScanHit[] = [];
  for (const row of rows) {
    for (const url of row.images) {
      if (!wanted.has(url)) continue;
      hits.push({
        kind: "review",
        id: row.id,
        label: row.product.titleBn || row.product.titleEn,
        field: "photo",
        url,
        href: "/admin/reviews",
      });
    }
  }
  return hits;
}

const SETTING_IMAGE_KEYS: { key: string; field: string; label: string; href: string }[] = [
  { key: "branding.logo_url", field: "logo", label: "Store logo (Settings)", href: "/admin/settings" },
  { key: "branding.favicon_url", field: "favicon", label: "Favicon (Settings)", href: "/admin/settings" },
  { key: "seo.default_og_image", field: "ogImage", label: "Default OG image (SEO)", href: "/admin/settings/seo" },
];

async function scanSettings(urls: string[]): Promise<ScanHit[]> {
  const rows = await prisma.setting.findMany({
    where: {
      key: { in: SETTING_IMAGE_KEYS.map((k) => k.key) },
      value: { in: urls },
      valueEncrypted: false,
    },
    select: { key: true, value: true },
  });
  return rows.map((row) => {
    const meta = SETTING_IMAGE_KEYS.find((k) => k.key === row.key) as (typeof SETTING_IMAGE_KEYS)[number];
    return {
      kind: "setting" as const,
      id: row.key,
      label: meta.label,
      field: meta.field,
      url: row.value,
      href: meta.href,
    };
  });
}

export const HERO_SLIDES_SETTING_KEY = "cms.home.hero_slides";

interface HeroSlideShape {
  id?: unknown;
  headlineBn?: unknown;
  headlineEn?: unknown;
  imageUrl?: unknown;
}

function heroSlideHits(parsed: unknown, wanted: Set<string>): ScanHit[] {
  if (!Array.isArray(parsed)) return [];
  const hits: ScanHit[] = [];
  parsed.forEach((slide, index) => {
    const s = slide as HeroSlideShape | null;
    if (!s || typeof s.imageUrl !== "string" || !wanted.has(s.imageUrl)) return;
    const headline =
      (typeof s.headlineBn === "string" && s.headlineBn) ||
      (typeof s.headlineEn === "string" && s.headlineEn) ||
      "";
    hits.push({
      kind: "heroSlide",
      id: typeof s.id === "string" ? s.id : `slide-${index}`,
      label: headline || "Hero slide",
      field: "image",
      url: s.imageUrl,
      href: "/admin/content",
    });
  });
  return hits;
}

async function scanHeroSlides(urls: string[]): Promise<ScanHit[]> {
  const row = await prisma.setting.findUnique({ where: { key: HERO_SLIDES_SETTING_KEY } });
  if (!row || row.valueEncrypted) return [];
  try {
    return heroSlideHits(JSON.parse(row.value), new Set(urls));
  } catch {
    return [];
  }
}

/** Image-URL matches inside one landing page's sectionsJson
 *  envelope ({ seo?, sections[] }). Unknown shapes simply yield no
 *  hits — detection is best-effort over the KNOWN section shapes. */
function landingHits(sectionsJson: unknown, wanted: Set<string>): { field: string; url: string }[] {
  if (typeof sectionsJson !== "object" || sectionsJson === null) return [];
  const envelope = sectionsJson as { seo?: unknown; sections?: unknown };
  const hits: { field: string; url: string }[] = [];
  const seo = envelope.seo as { ogImageUrl?: unknown } | null | undefined;
  if (seo && typeof seo.ogImageUrl === "string" && wanted.has(seo.ogImageUrl)) {
    hits.push({ field: "ogImage", url: seo.ogImageUrl });
  }
  if (Array.isArray(envelope.sections)) {
    for (const section of envelope.sections) {
      const s = section as { type?: unknown; imageUrl?: unknown; images?: unknown } | null;
      if (!s) continue;
      if (
        (s.type === "hero" || s.type === "image_banner") &&
        typeof s.imageUrl === "string" &&
        wanted.has(s.imageUrl)
      ) {
        hits.push({ field: s.type === "hero" ? "hero" : "banner", url: s.imageUrl });
      }
      if (s.type === "gallery" && Array.isArray(s.images)) {
        for (const image of s.images) {
          const url = (image as { url?: unknown } | null)?.url;
          if (typeof url === "string" && wanted.has(url)) hits.push({ field: "gallery", url });
        }
      }
    }
  }
  return hits;
}

async function scanLandingPages(urls: string[]): Promise<ScanHit[]> {
  const wanted = new Set(urls);
  const rows = await prisma.landingPage.findMany({
    select: { id: true, title: true, sectionsJson: true },
  });
  const hits: ScanHit[] = [];
  for (const row of rows) {
    for (const hit of landingHits(row.sectionsJson, wanted)) {
      hits.push({
        kind: "landing",
        id: row.id,
        label: row.title,
        field: hit.field,
        url: hit.url,
        href: "/admin/landing",
      });
    }
  }
  return hits;
}

/** Run every scanner over a set of URLs. Returns usages grouped by
 *  the URL they matched. */
export async function findUsagesForUrls(urls: string[]): Promise<Map<string, MediaUsage[]>> {
  const unique = [...new Set(urls.filter((u) => typeof u === "string" && u !== ""))];
  const byUrl = new Map<string, MediaUsage[]>();
  if (unique.length === 0) return byUrl;
  const scans = await Promise.all([
    scanProductGallery(unique),
    scanProductOg(unique),
    scanVariantImages(unique),
    scanCategoryImages(unique),
    scanBrandLogos(unique),
    scanReviewPhotos(unique),
    scanSettings(unique),
    scanHeroSlides(unique),
    scanLandingPages(unique),
  ]);
  for (const hits of scans) {
    for (const hit of hits) {
      const list = byUrl.get(hit.url) ?? [];
      list.push(hit);
      byUrl.set(hit.url, list);
    }
  }
  return byUrl;
}

/**
 * Vendor KYC documents referencing an asset by STORAGE KEY (wave
 * M9) — the one usage source that stores no URL. The hit's `url`
 * is the asset's own url (its app route for private assets) so the
 * usage groups with the asset like every other source.
 */
async function scanVendorDocuments(storageKey: string, assetUrl: string): Promise<ScanHit[]> {
  if (!storageKey) return [];
  const rows = await prisma.vendorDocument.findMany({
    where: { storageKey },
    select: { id: true, kind: true, vendor: { select: { name: true } } },
  });
  return rows.map((row) => ({
    kind: "vendorDocument" as const,
    id: row.id,
    label: `Vendor KYC (${row.kind}) — ${row.vendor.name}`,
    field: "kycDocument",
    url: assetUrl,
    href: "/admin/vendors",
  }));
}

async function loadAssetRef(assetId: string): Promise<MediaAssetRef | null> {
  const row = await prisma.mediaAsset.findUnique({
    where: { id: assetId },
    select: { id: true, url: true, variants: true, storageKey: true },
  });
  return row;
}

/** Usages of ONE asset (live or trashed), across all of its URLs. */
export async function getMediaUsage(
  assetId: string,
): Promise<{ count: number; usages: MediaUsage[] } | null> {
  const asset = await loadAssetRef(assetId);
  if (!asset) return null;
  const byUrl = await findUsagesForUrls(mediaAssetUrls(asset));
  const usages = [...byUrl.values()].flat();
  if (asset.storageKey) {
    usages.push(...(await scanVendorDocuments(asset.storageKey, asset.url)));
  }
  return { count: usages.length, usages };
}

/** Batch usage counts for a list of assets (one scan over the union
 *  of their URLs). Assets that do not exist are simply absent. */
export async function getMediaUsageCounts(assetIds: string[]): Promise<Record<string, number>> {
  const unique = [...new Set(assetIds)];
  if (unique.length === 0) return {};
  const rows = await prisma.mediaAsset.findMany({
    where: { id: { in: unique } },
    select: { id: true, url: true, variants: true, storageKey: true },
  });
  const urlToAsset = new Map<string, string>();
  for (const row of rows) {
    for (const url of mediaAssetUrls(row)) urlToAsset.set(url, row.id);
  }
  const byUrl = await findUsagesForUrls([...urlToAsset.keys()]);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.id] = 0;
  for (const [url, usages] of byUrl) {
    const assetId = urlToAsset.get(url);
    if (assetId) counts[assetId] = (counts[assetId] ?? 0) + usages.length;
  }
  // Wave M9: vendor KYC documents reference assets by storageKey —
  // one batched scan over every candidate key, added to the counts
  // so the delete guards protect KYC-linked (private) assets too.
  const keyToAsset = new Map<string, string>();
  for (const row of rows) {
    if (row.storageKey) keyToAsset.set(row.storageKey, row.id);
  }
  if (keyToAsset.size > 0) {
    const docRows = await prisma.vendorDocument.findMany({
      where: { storageKey: { in: [...keyToAsset.keys()] } },
      select: { storageKey: true },
    });
    for (const doc of docRows) {
      const assetId = doc.storageKey ? keyToAsset.get(doc.storageKey) : undefined;
      if (assetId) counts[assetId] = (counts[assetId] ?? 0) + 1;
    }
  }
  return counts;
}

/* ------------------------------------------------------------------ */
/* Replace everywhere (wave M4)                                        */
/* ------------------------------------------------------------------ */

export class MediaReplaceError extends Error {
  readonly code = "REPLACE_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "MediaReplaceError";
  }
}

export interface MediaReplaceSkipped {
  usage: MediaUsage;
  reason: string;
}

export interface MediaReplaceResult {
  oldAssetId: string;
  newAssetId: string;
  /** Usages that were re-pointed at the new asset. */
  updated: MediaUsage[];
  /** Usages that could NOT be re-pointed (see reason) — they still
   *  point at the old asset's URL, which keeps working because the
   *  old storage objects are not deleted by a replace. */
  skipped: MediaReplaceSkipped[];
}

/** Map old-asset URLs → new-asset URLs: original → original, and
 *  each rendition kind → the same kind on the new asset. A rendition
 *  kind the new asset lacks produces NO mapping (its usages are
 *  reported skipped, never silently pointed at a different size). */
function buildUrlMap(oldAsset: MediaAssetRef, newAsset: MediaAssetRef): Map<string, string> {
  const map = new Map<string, string>();
  map.set(oldAsset.url, newAsset.url);
  const newByKind = new Map<string, string>();
  if (typeof newAsset.variants === "object" && newAsset.variants !== null) {
    for (const [kind, variant] of Object.entries(newAsset.variants as Record<string, unknown>)) {
      const url = (variant as { url?: unknown } | null)?.url;
      if (typeof url === "string" && url !== "") newByKind.set(kind, url);
    }
  }
  if (typeof oldAsset.variants === "object" && oldAsset.variants !== null) {
    for (const [kind, variant] of Object.entries(oldAsset.variants as Record<string, unknown>)) {
      const url = (variant as { url?: unknown } | null)?.url;
      if (typeof url !== "string" || url === "") continue;
      const target = newByKind.get(kind);
      if (target) map.set(url, target);
    }
  }
  return map;
}

/** Rewrite image URLs inside a landing envelope in place (parsed
 *  object). Returns how many references were rewritten. */
function remapLandingJson(sectionsJson: unknown, urlMap: Map<string, string>): number {
  if (typeof sectionsJson !== "object" || sectionsJson === null) return 0;
  const envelope = sectionsJson as { seo?: { ogImageUrl?: unknown }; sections?: unknown };
  let changed = 0;
  if (envelope.seo && typeof envelope.seo.ogImageUrl === "string" && urlMap.has(envelope.seo.ogImageUrl)) {
    envelope.seo.ogImageUrl = urlMap.get(envelope.seo.ogImageUrl);
    changed += 1;
  }
  if (Array.isArray(envelope.sections)) {
    for (const section of envelope.sections) {
      const s = section as { type?: unknown; imageUrl?: unknown; images?: unknown } | null;
      if (!s) continue;
      if (
        (s.type === "hero" || s.type === "image_banner") &&
        typeof s.imageUrl === "string" &&
        urlMap.has(s.imageUrl)
      ) {
        s.imageUrl = urlMap.get(s.imageUrl);
        changed += 1;
      }
      if (s.type === "gallery" && Array.isArray(s.images)) {
        for (const image of s.images) {
          const img = image as { url?: unknown } | null;
          if (img && typeof img.url === "string" && urlMap.has(img.url)) {
            img.url = urlMap.get(img.url);
            changed += 1;
          }
        }
      }
    }
  }
  return changed;
}

/**
 * Replace an asset's file everywhere it is used: the caller has
 * already uploaded the replacement as a NEW asset (existing
 * ticket/confirm flow); this re-points every known usage of the
 * old asset at the new asset inside one transaction, then
 * soft-deletes the old asset. Usages whose URL has no counterpart
 * on the new asset (a rendition kind the new upload did not
 * generate) are NOT touched and are reported in `skipped`.
 */
export async function replaceMediaAsset(input: {
  oldAssetId: string;
  newAssetId: string;
}): Promise<MediaReplaceResult> {
  if (input.oldAssetId === input.newAssetId) {
    throw new MediaReplaceError("The replacement must be a different file.");
  }
  const [oldAsset, newAsset] = await Promise.all([
    prisma.mediaAsset.findUnique({
      where: { id: input.oldAssetId },
      select: { id: true, url: true, variants: true, deletedAt: true },
    }),
    prisma.mediaAsset.findUnique({
      where: { id: input.newAssetId },
      select: { id: true, url: true, variants: true, deletedAt: true },
    }),
  ]);
  if (!oldAsset) throw new MediaReplaceError("The file being replaced was not found.");
  if (!newAsset) throw new MediaReplaceError("The replacement file was not found in the library.");
  if (oldAsset.deletedAt !== null) throw new MediaReplaceError("The file being replaced is in the trash.");
  if (newAsset.deletedAt !== null) throw new MediaReplaceError("The replacement file is in the trash.");

  const urlMap = buildUrlMap(oldAsset, newAsset);
  const usage = await getMediaUsage(oldAsset.id);
  const allUsages = usage?.usages ?? [];
  // Wave M9: vendor KYC documents reference the file by storageKey,
  // not by a URL replace can rewrite — and unlike a skipped URL
  // usage (whose target keeps loading from storage), replacing
  // would soft-delete this asset and the private route refuses
  // trashed assets, silently breaking the vendor's KYC download.
  // So a KYC-linked file cannot be replaced until the document
  // record is removed; refuse loudly instead of breaking it.
  if (allUsages.some((u) => u.kind === "vendorDocument")) {
    throw new MediaReplaceError(
      "This file is linked to a vendor KYC document — it cannot be replaced here. Remove the document record first, then replace the file.",
    );
  }
  const updated = allUsages.filter((u) => urlMap.has(u.url));
  const skipped: MediaReplaceSkipped[] = allUsages
    .filter((u) => !urlMap.has(u.url))
    .map((u) => ({
      usage: u,
      reason:
        "The replacement file has no matching rendition for this URL, so this reference was left pointing at the old file.",
    }));

  const reviewIds = [...new Set(updated.filter((u) => u.kind === "review").map((u) => u.id))];
  const landingIds = [...new Set(updated.filter((u) => u.kind === "landing").map((u) => u.id))];
  const touchesHeroSlides = updated.some((u) => u.kind === "heroSlide");

  await prisma.$transaction(
    async (tx) => {
      // Scalar sources: one updateMany per distinct (kind, field,
      // fromUrl) — the writers match on URL equality, so one
      // application covers every usage of that URL in that source.
      const applied = new Set<string>();
      for (const u of updated) {
        const to = urlMap.get(u.url) as string;
        const key = `${u.kind}:${u.field}:${u.url}`;
        if (applied.has(key)) continue;
        applied.add(key);
        if (u.kind === "product" && u.field === "gallery") {
          await tx.productImage.updateMany({ where: { url: u.url }, data: { url: to } });
        } else if (u.kind === "product" && u.field === "ogImage") {
          await tx.product.updateMany({ where: { ogImage: u.url }, data: { ogImage: to } });
        } else if (u.kind === "product" && u.field === "variantImage") {
          await tx.productVariant.updateMany({ where: { imageUrl: u.url }, data: { imageUrl: to } });
        } else if (u.kind === "category") {
          await tx.category.updateMany({ where: { imageUrl: u.url }, data: { imageUrl: to } });
        } else if (u.kind === "brand") {
          await tx.brand.updateMany({ where: { logoUrl: u.url }, data: { logoUrl: to } });
        } else if (u.kind === "setting") {
          await tx.setting.updateMany({
            where: { key: u.id, value: u.url },
            data: { value: to },
          });
        }
        // review / heroSlide / landing are per-entity Json/array
        // writes, handled after this loop.
      }

      // Review photo arrays: rewrite the matched entries in place.
      if (reviewIds.length > 0) {
        const reviews = await tx.review.findMany({
          where: { id: { in: reviewIds } },
          select: { id: true, images: true },
        });
        for (const review of reviews) {
          const next = review.images.map((url) => urlMap.get(url) ?? url);
          if (next.some((url, i) => url !== review.images[i])) {
            await tx.review.update({ where: { id: review.id }, data: { images: next } });
          }
        }
      }

      // Hero slides document (Setting row holding a Json array).
      if (touchesHeroSlides) {
        const row = await tx.setting.findUnique({ where: { key: HERO_SLIDES_SETTING_KEY } });
        if (row && !row.valueEncrypted) {
          try {
            const parsed: unknown = JSON.parse(row.value);
            if (Array.isArray(parsed)) {
              let changed = 0;
              for (const slide of parsed) {
                const s = slide as HeroSlideShape | null;
                if (s && typeof s.imageUrl === "string" && urlMap.has(s.imageUrl)) {
                  s.imageUrl = urlMap.get(s.imageUrl);
                  changed += 1;
                }
              }
              if (changed > 0) {
                await tx.setting.update({
                  where: { key: HERO_SLIDES_SETTING_KEY },
                  data: { value: JSON.stringify(parsed) },
                });
              }
            }
          } catch {
            // Unparseable stored document: nothing was scanned from
            // it either, so there is nothing to rewrite.
          }
        }
      }

      // Landing pages: rewrite the envelope Json per page.
      if (landingIds.length > 0) {
        const pages = await tx.landingPage.findMany({
          where: { id: { in: landingIds } },
          select: { id: true, sectionsJson: true },
        });
        for (const page of pages) {
          // Clone before mutating so Prisma never receives a
          // reference it handed us.
          const draft: unknown = JSON.parse(JSON.stringify(page.sectionsJson ?? null));
          if (remapLandingJson(draft, urlMap) > 0) {
            await tx.landingPage.update({
              where: { id: page.id },
              data: { sectionsJson: draft as object },
            });
          }
        }
      }

      // Finally soft-delete the old asset (direct update, NOT the
      // guarded soft-delete: skipped usages may legitimately still
      // point at it, and its storage objects stay, so those
      // references keep working; the delete guard will still stop
      // a later permanent delete while they do).
      await tx.mediaAsset.update({
        where: { id: oldAsset.id },
        data: { deletedAt: new Date() },
      });
    },
    { maxWait: 5000, timeout: 30000 },
  );

  return { oldAssetId: oldAsset.id, newAssetId: newAsset.id, updated, skipped };
}
