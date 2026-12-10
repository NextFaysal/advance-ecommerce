/**
 * Media Library service — SERVER side (wave W1).
 *
 * The library is metadata over the presigned direct-to-storage
 * pipeline in src/catalog/media-server.ts: file bytes NEVER pass
 * through this server. Flow:
 *   1. createMediaUploadTickets() — validate + mint presigned PUT
 *      tickets (originals + client-generated WebP renditions).
 *   2. The browser PUTs each file straight to R2/S3.
 *   3. confirmMediaAsset() — persist the MediaAsset row, but ONLY for
 *      keys/URLs this store's storage could have minted under the
 *      `media/` prefix (fail-closed, same discipline as review photos).
 *   4. list / update / soft-delete / folders for the admin library UI.
 *
 * Deletion starts SOFT (deletedAt): the row disappears from every
 * list immediately but the storage object stays. Wave M3 adds the
 * second half — a trash view with restore, PERMANENT delete (the
 * signed-DELETE signer now exists in media-server.ts: the original
 * object + every variant object are deleted first and the DB row is
 * hard-deleted ONLY when every object delete succeeded, so the
 * library never claims a deletion storage did not perform), and an
 * orphan sweep comparing bucket objects under `media/` against the
 * keys the DB tracks.
 *
 * Wave M4 guards both delete paths with usage: src/media/usage.ts
 * scans the known fields that store asset URLs (product gallery /
 * OG / variant images, category, brand, reviews, branding + SEO
 * settings, hero slides, landing pages). Soft delete refuses an
 * in-use asset (MediaInUseError); permanent delete reports the
 * refusal per asset and keeps the row. Replace lives in usage.ts.
 *
 * Wave M5 adds the by-hash duplicate lookup (a prompt hint only —
 * the hash is client-supplied), the bulk metadata tools below
 * (move / alt-text template / rename — display fields only, the
 * storageKey is never renamed), and import-from-URL, whose
 * SSRF-guarded fetcher lives in src/media/import-url.ts.
 *
 * Wave M9 adds PRIVATE media: an asset confirmed with
 * visibility "private" is stored under the `private/` prefix and
 * its row's url (and every variant url) is rewritten at confirm
 * time to the authenticated app route /api/v1/media/private/<id> —
 * the bucket URL is never stored on the row, so nothing that reads
 * the row can leak a direct link. That route authorizes EVERY
 * request (staff with media.view, or an owner context such as the
 * vendor whose KYC document references the asset) and 302s to a
 * presigned GET valid for 10 minutes; downloads are audit-logged
 * (media.private_download). The picker list is forced public-only
 * server-side (publicOnly), so private assets can never be picked
 * into a public field. Bucket-policy note: this is the app-layer
 * gate — for storage-layer privacy the bucket must not publicly
 * serve the `private/` prefix either.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  buildMediaVariantKey,
  createMediaUploads,
  deleteStorageObject,
  isStoreMediaUrl,
  isStorePrivateMediaUrl,
  listStorageObjects,
  mediaPublicUrl,
  presignGetObject,
  resolveStorageConfig,
  type CreateUploadsResult,
  type MediaUploadFileRequest,
} from "@/catalog/media-server";

import { getMediaUsageCounts } from "./usage";

export type { CreateUploadsResult, MediaUploadFileRequest };

/** Asset visibility (wave M9). "public" = direct bucket URL (the
 *  pre-M9 behaviour of every row); "private" = `private/` prefix +
 *  the authenticated app route as the row's url. */
export type MediaVisibility = "public" | "private";

/** The app route a private asset's url points at. The route
 *  authorizes per request and 302s to a short-lived presigned GET —
 *  it is the ONLY url a private row ever exposes. */
export function privateMediaUrl(assetId: string): string {
  return `/api/v1/media/private/${assetId}`;
}

/** The url stored for one rendition of a private asset: the same
 *  app route, selecting the rendition via ?variant=. */
function privateVariantUrl(assetId: string, kind: string): string {
  return `${privateMediaUrl(assetId)}?variant=${kind}`;
}
// Row/arg types are INFERRED from the generated client (house pattern:
// apps/web has no direct @prisma/client dependency).
export type MediaAssetRow = Awaited<ReturnType<typeof prisma.mediaAsset.create>>;
type MediaAssetWhere = NonNullable<Parameters<typeof prisma.mediaAsset.findMany>[0]>["where"];
type MediaAssetUpdateData = NonNullable<Parameters<typeof prisma.mediaAsset.update>[0]>["data"];

/* ------------------------------------------------------------------ */
/* Audit (same pattern as writeCatalogAudit in src/catalog/api.ts,   */
/* with the media entity type)                                        */
/* ------------------------------------------------------------------ */

export async function writeMediaAudit(input: {
  actorId: string | null;
  action:
    | "media.upload"
    | "media.update"
    | "media.delete"
    | "media.restore"
    | "media.permanent_delete"
    | "media.orphan_sweep"
    | "media.orphan_delete"
    | "media.replace"
    | "media.bulk_update"
    | "media.import"
    | "media.ai_alt_text"
    | "media.ai_bg_remove"
    | "media.private_download";
  entityId?: string | null;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  ip?: string;
  userAgent?: string;
}): Promise<void> {
  try {
    const { writeAudit } = await import("@/lib/audit");
    await writeAudit({ ...input, entityType: "MediaAsset" });
  } catch {
    // Audit lib already logs its own failures; never fail the API
    // call on audit errors.
  }
}

/* ------------------------------------------------------------------ */
/* Upload tickets                                                      */
/* ------------------------------------------------------------------ */

export async function createMediaUploadTickets(input: {
  folder?: string | null;
  /** Wave M9: mint the batch under the `private/` prefix. */
  visibility?: MediaVisibility;
  files: MediaUploadFileRequest[];
}): Promise<CreateUploadsResult> {
  // Wave M2: a rendition ticket against an EXISTING original
  // (variantOfKey — used by variant regeneration) is minted only
  // when a live MediaAsset actually owns that storage key, so the
  // minter can never be used to write rendition keys for objects
  // the library does not track. One batched lookup for the batch.
  const existingKeys = [
    ...new Set(input.files.map((f) => f.variantOfKey).filter((k): k is string => typeof k === "string" && k !== "")),
  ];
  if (existingKeys.length > 0) {
    const owned = await prisma.mediaAsset.findMany({
      where: { storageKey: { in: existingKeys }, deletedAt: null },
      select: { storageKey: true },
    });
    const ownedSet = new Set(owned.map((row) => row.storageKey));
    for (const key of existingKeys) {
      if (!ownedSet.has(key)) {
        return {
          ok: false,
          code: "INVALID_FILE",
          message: "rendition-এর মূল ফাইলটি লাইব্রেরিতে পাওয়া যায়নি।",
        };
      }
    }
  }
  return createMediaUploads({ folder: input.folder, visibility: input.visibility, files: input.files });
}

/* ------------------------------------------------------------------ */
/* Confirm (persist after the client's direct PUTs succeed)            */
/* ------------------------------------------------------------------ */

// A `type` (not interface) so values are assignable to Prisma's
// InputJsonValue for the variants Json column.
export type MediaVariantInput = {
  key: string;
  url: string;
  width: number;
};

export interface ConfirmMediaAssetInput {
  storageKey: string;
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  /** Video duration in seconds (wave M7), read client-side from the
   *  file's metadata. Client-supplied and unverifiable (the server
   *  never sees the bytes) — stored as a display hint only. */
  durationSeconds?: number | null;
  altText?: string | null;
  title?: string | null;
  caption?: string | null;
  folder?: string | null;
  variants?: { thumb?: MediaVariantInput; medium?: MediaVariantInput; large?: MediaVariantInput } | null;
  /** Client-computed SHA-256 hex of the original file, when the
   *  browser could compute one. Stored as a dedupe hint only — the
   *  server never sees the bytes, so it cannot verify it. */
  hash?: string | null;
  uploadedById?: string | null;
  /** Wave M9: "private" stores the object under the `private/`
   *  prefix and rewrites the row's url (+ variant urls) to the
   *  authenticated app route — the submitted bucket URL is used
   *  ONLY as the fail-closed proof that the key was minted by this
   *  store's private minter, and is never persisted. Default
   *  "public" (the pre-M9 behaviour). */
  visibility?: MediaVisibility;
}

export class MediaValidationError extends Error {
  readonly code = "VALIDATION_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "MediaValidationError";
  }
}

/**
 * Persist one uploaded asset. Fail-closed ownership check: storage
 * must be configured, the key must live under `media/`, and every URL
 * (asset + variants) must be EXACTLY the public URL this store's
 * storage config derives for its key — a foreign host, another
 * prefix, or a URL/key mismatch is rejected, never stored.
 */
export async function confirmMediaAsset(input: ConfirmMediaAssetInput): Promise<MediaAssetRow> {
  const config = await resolveStorageConfig();
  if (config === null) {
    throw new MediaValidationError("Storage is not configured; cannot confirm a media asset.");
  }
  const visibility: MediaVisibility = input.visibility === "private" ? "private" : "public";
  const keyPrefix = visibility === "private" ? "private/" : "media/";
  if (!input.storageKey.startsWith(keyPrefix) || input.storageKey.includes("..")) {
    throw new MediaValidationError(`Invalid storage key: ${input.storageKey}`);
  }
  const urlBelongs =
    visibility === "private" ? await isStorePrivateMediaUrl(input.url) : await isStoreMediaUrl(input.url);
  if (!urlBelongs || input.url !== mediaPublicUrl(config, input.storageKey)) {
    throw new MediaValidationError("Asset URL does not belong to this store's media storage.");
  }
  const variants: Record<string, MediaVariantInput> = {};
  for (const [name, variant] of Object.entries(input.variants ?? {})) {
    if (!variant) continue;
    if (
      !variant.key.startsWith(keyPrefix) ||
      variant.url !== mediaPublicUrl(config, variant.key) ||
      !Number.isInteger(variant.width) ||
      variant.width <= 0 ||
      // Private renditions must be THE derived rendition of this
      // original (buildMediaVariantKey) — a private row may never
      // point at an arbitrary private/ object.
      (visibility === "private" &&
        name !== "thumb" &&
        name !== "medium" &&
        name !== "large") ||
      (visibility === "private" &&
        variant.key !== buildMediaVariantKey(input.storageKey, name as "thumb" | "medium" | "large"))
    ) {
      throw new MediaValidationError(`Invalid ${name} variant for media asset.`);
    }
    variants[name] = { key: variant.key, url: variant.url, width: variant.width };
  }
  const hash =
    typeof input.hash === "string" && /^[a-f0-9]{64}$/i.test(input.hash) ? input.hash.toLowerCase() : null;
  // Duration is client-read metadata: keep only a sane finite value,
  // anything else stores NULL (same fail-soft discipline as `hash`).
  const durationSeconds =
    typeof input.durationSeconds === "number" &&
    Number.isFinite(input.durationSeconds) &&
    input.durationSeconds > 0 &&
    input.durationSeconds <= 86400
      ? Math.round(input.durationSeconds * 1000) / 1000
      : null;

  const data = {
    storageKey: input.storageKey,
    url: input.url,
    filename: input.filename,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    width: input.width ?? null,
    height: input.height ?? null,
    durationSeconds,
    altText: input.altText ?? null,
    title: input.title ?? null,
    caption: input.caption ?? null,
    folder: input.folder ?? null,
    variants: Object.keys(variants).length > 0 ? variants : undefined,
    hash,
    uploadedById: input.uploadedById ?? null,
    visibility,
  };
  if (visibility === "public") {
    return prisma.mediaAsset.create({ data });
  }
  // Private: the row is created with the (validated) bucket URL
  // only as a stepping stone — in the SAME transaction its url and
  // every variant url are rewritten to the authenticated app
  // route, so the bucket URL is never the persisted state anyone
  // can read. The storage KEYS stay on the row: the private route
  // resolves them server-side per authorized request.
  return prisma.$transaction(async (tx) => {
    const created = await tx.mediaAsset.create({ data });
    const rewrittenVariants: Record<string, MediaVariantInput> = {};
    for (const [name, variant] of Object.entries(variants)) {
      rewrittenVariants[name] = { ...variant, url: privateVariantUrl(created.id, name) };
    }
    return tx.mediaAsset.update({
      where: { id: created.id },
      data: {
        url: privateMediaUrl(created.id),
        variants: Object.keys(rewrittenVariants).length > 0 ? rewrittenVariants : undefined,
      },
    });
  });
}

/* ------------------------------------------------------------------ */
/* Duplicate lookup by content hash (wave M5)                          */
/* ------------------------------------------------------------------ */

/**
 * Live assets whose stored SHA-256 equals `hash` — the dedupe HINT
 * behind the upload flow's "already in library" prompt. The hash is
 * client-supplied and unverifiable (uploads never pass through this
 * server), so a match is only ever a prompt for the admin, never a
 * silent merge or a block. A malformed hash matches nothing.
 * Trashed rows are excluded: a trashed twin should not warn.
 */
export async function findLiveMediaAssetsByHash(hash: string): Promise<MediaAssetRow[]> {
  if (!/^[a-f0-9]{64}$/i.test(hash)) return [];
  return prisma.mediaAsset.findMany({
    where: { hash: hash.toLowerCase(), deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
}

/* ------------------------------------------------------------------ */
/* List / folders                                                      */
/* ------------------------------------------------------------------ */

export interface ListMediaAssetsInput {
  q?: string | null;
  /** Exact mime ("application/pdf") or prefix ("image/") filter. */
  type?: string | null;
  folder?: string | null;
  page?: number;
  pageSize?: number;
  /** Wave M3: list the trash (soft-deleted rows) instead of the
   *  live library. Trash rows sort by deletion time, newest first. */
  trash?: boolean;
  /** Wave M9: restrict to one visibility. Unset = both. */
  visibility?: MediaVisibility | null;
  /** Wave M9: force public-only results regardless of any other
   *  filter — the MediaPicker queries with this so a private asset
   *  can never be picked into a public field, enforced here in the
   *  service (not just hidden in the picker UI). */
  publicOnly?: boolean;
}

export async function listMediaAssets(input: ListMediaAssetsInput): Promise<{
  items: MediaAssetRow[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(input.pageSize ?? 24)));
  const where: MediaAssetWhere = input.trash ? { deletedAt: { not: null } } : { deletedAt: null };
  if (input.publicOnly) where.visibility = "public";
  else if (input.visibility) where.visibility = input.visibility;
  if (input.folder) where.folder = input.folder;
  if (input.type) {
    // "image/png" = exact mime; "image", "image/" = prefix filter.
    where.mimeType =
      input.type.includes("/") && !input.type.endsWith("/")
        ? input.type
        : { startsWith: input.type.endsWith("/") ? input.type : `${input.type}/` };
  }
  const q = (input.q ?? "").trim();
  if (q) {
    where.OR = [
      { filename: { contains: q, mode: "insensitive" } },
      { title: { contains: q, mode: "insensitive" } },
      { altText: { contains: q, mode: "insensitive" } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.mediaAsset.findMany({
      where,
      orderBy: input.trash ? { deletedAt: "desc" } : { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.mediaAsset.count({ where }),
  ]);
  return { items, total, page, pageSize };
}

/** Distinct folder names among live assets, with per-folder counts.
 *  Assets without a folder are reported under `folder: null`. */
export async function listFolders(): Promise<{ folder: string | null; count: number }[]> {
  const grouped = await prisma.mediaAsset.groupBy({
    by: ["folder"],
    where: { deletedAt: null },
    _count: { _all: true },
    orderBy: { folder: "asc" },
  });
  return grouped.map((g) => ({ folder: g.folder, count: g._count._all }));
}

/* ------------------------------------------------------------------ */
/* Update / soft delete                                                */
/* ------------------------------------------------------------------ */

export async function updateMediaAsset(
  id: string,
  input: {
    altText?: string | null;
    title?: string | null;
    caption?: string | null;
    folder?: string | null;
    /** Focal point (wave M1): 0..1 fractions or null to clear. */
    focalX?: number | null;
    focalY?: number | null;
    /** Rendition merge (wave M2): the provided kinds replace those
     *  kinds on the asset; kinds not mentioned are preserved. Used
     *  by variant regeneration to attach a freshly minted rendition
     *  to an existing asset. Entries pass the SAME fail-closed
     *  key/URL ownership validation as confirm. */
    variants?: { thumb?: MediaVariantInput; medium?: MediaVariantInput; large?: MediaVariantInput } | null;
  },
): Promise<MediaAssetRow> {
  const existing = await prisma.mediaAsset.findFirst({ where: { id, deletedAt: null } });
  if (!existing) throw new Error("Media asset not found");
  const data: MediaAssetUpdateData = {};
  if (input.altText !== undefined) data.altText = input.altText;
  if (input.title !== undefined) data.title = input.title;
  if (input.caption !== undefined) data.caption = input.caption;
  if (input.folder !== undefined) data.folder = input.folder;
  if (input.variants !== undefined && input.variants !== null) {
    const config = await resolveStorageConfig();
    if (config === null) {
      throw new MediaValidationError("Storage is not configured; cannot update media variants.");
    }
    const isPrivate = existing.visibility === "private";
    const keyPrefix = isPrivate ? "private/" : "media/";
    const merged: Record<string, MediaVariantInput> = {};
    const existingVariants = existing.variants;
    if (typeof existingVariants === "object" && existingVariants !== null) {
      for (const [name, variant] of Object.entries(existingVariants)) {
        const v = variant as Partial<MediaVariantInput> | null;
        if (v && typeof v.key === "string" && typeof v.url === "string" && typeof v.width === "number") {
          merged[name] = { key: v.key, url: v.url, width: v.width };
        }
      }
    }
    for (const [name, variant] of Object.entries(input.variants)) {
      if (!variant) continue;
      if (
        !variant.key.startsWith(keyPrefix) ||
        variant.key.includes("..") ||
        variant.url !== mediaPublicUrl(config, variant.key) ||
        !Number.isInteger(variant.width) ||
        variant.width <= 0 ||
        // Private renditions must be the derived rendition of THIS
        // asset's original (same rule as confirm, wave M9).
        (isPrivate &&
          (name !== "thumb" && name !== "medium" && name !== "large")) ||
        (isPrivate &&
          variant.key !== buildMediaVariantKey(existing.storageKey, name as "thumb" | "medium" | "large"))
      ) {
        throw new MediaValidationError(`Invalid ${name} variant for media asset.`);
      }
      // A private row never stores a bucket URL: the merged entry
      // keeps the app-route url (the submitted bucket URL was only
      // the ownership proof above).
      merged[name] = isPrivate
        ? { key: variant.key, url: privateVariantUrl(id, name), width: variant.width }
        : { key: variant.key, url: variant.url, width: variant.width };
    }
    data.variants = merged;
  }
  for (const key of ["focalX", "focalY"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (
      value !== null &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    ) {
      throw new MediaValidationError(`${key} must be a fraction between 0 and 1.`);
    }
    data[key] = value;
  }
  return prisma.mediaAsset.update({ where: { id }, data });
}

/* ------------------------------------------------------------------ */
/* Bulk metadata tools (wave M5)                                       */
/* ------------------------------------------------------------------ */

export interface BulkUpdateMediaAssetsInput {
  ids: string[];
  /** Move to this folder (null = clear the folder). Undefined = no move. */
  folder?: string | null;
  /** Alt-text template applied per asset. Placeholders: {filename}
   *  (the asset's filename without its extension) and {folder} (its
   *  folder AFTER any move in the same call; empty when none). */
  altTextTemplate?: string;
  /** Rename pattern: new filename = prefix + zero-padded sequence +
   *  the asset's ORIGINAL extension; the title follows the new stem.
   *  Display metadata only — storageKey (and therefore every URL and
   *  variant key) is NEVER touched, so nothing that references the
   *  asset can break. */
  rename?: { prefix: string; start?: number };
}

/** File extension (with dot) of a filename, "" when it has none. */
function filenameExtension(filename: string): string {
  const match = /\.[a-z0-9]{1,10}$/i.exec(filename.trim());
  return match ? match[0].toLowerCase() : "";
}

function filenameStem(filename: string): string {
  const ext = filenameExtension(filename);
  return ext ? filename.slice(0, -ext.length) : filename;
}

/**
 * Apply the library's bulk tools to a set of live assets in ONE
 * transaction: move-to-folder, alt-text template, rename pattern.
 * Assets are processed newest-first (the library's own order), which
 * is also the order rename sequences are handed out in. Ids that are
 * missing or trashed are skipped silently — the response reports how
 * many rows were actually updated. Values are trimmed and capped
 * here as well as at the route (defence in depth).
 */
export async function bulkUpdateMediaAssets(
  input: BulkUpdateMediaAssetsInput,
): Promise<{ updated: number; assets: MediaAssetRow[] }> {
  const unique = [...new Set(input.ids)];
  if (unique.length === 0) return { updated: 0, assets: [] };
  const rows = await prisma.mediaAsset.findMany({
    where: { id: { in: unique }, deletedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (rows.length === 0) return { updated: 0, assets: [] };

  const folder = input.folder === undefined ? undefined : input.folder?.trim().slice(0, 128) || null;
  const template = input.altTextTemplate?.trim().slice(0, 500);
  const renamePrefix = input.rename ? input.rename.prefix.trim().slice(0, 100) : null;
  const renameStart = input.rename ? Math.max(0, Math.floor(input.rename.start ?? 1)) : 0;
  // Zero-pad to at least 3 digits, wider when the batch needs it.
  const padWidth = Math.max(3, String(renameStart + rows.length - 1).length);

  const updates = rows.map((row, index) => {
    const data: MediaAssetUpdateData = {};
    const effectiveFolder = folder !== undefined ? folder : row.folder;
    if (folder !== undefined) data.folder = folder;
    if (renamePrefix !== null && input.rename) {
      const stem = `${renamePrefix}${String(renameStart + index).padStart(padWidth, "0")}`;
      data.filename = `${stem}${filenameExtension(row.filename)}`;
      data.title = stem;
    }
    if (template) {
      const stemForAlt = typeof data.filename === "string" ? filenameStem(data.filename) : filenameStem(row.filename);
      data.altText = template
        .replaceAll("{filename}", stemForAlt)
        .replaceAll("{folder}", effectiveFolder ?? "")
        .trim()
        .slice(0, 500);
    }
    return prisma.mediaAsset.update({ where: { id: row.id }, data });
  });
  const assets = await prisma.$transaction(updates);
  return { updated: assets.length, assets };
}

/**
 * Thrown by the delete paths (wave M4) when an asset is still
 * referenced by a known field somewhere in the system. Carries the
 * per-asset usage counts so the API can refuse with a clear,
 * actionable error instead of silently breaking live pages.
 */
export class MediaInUseError extends Error {
  readonly code = "MEDIA_IN_USE";
  readonly blocked: { id: string; filename: string; usageCount: number }[];
  constructor(blocked: { id: string; filename: string; usageCount: number }[]) {
    super(
      blocked
        .map((b) => `"${b.filename}" is used in ${b.usageCount} place(s)`)
        .join("; ") + " — unlink it before deleting.",
    );
    this.name = "MediaInUseError";
    this.blocked = blocked;
  }
}

/**
 * Soft-delete assets (sets deletedAt). Storage objects are NOT
 * deleted at this step — the row lands in the trash, from where it
 * can be restored or permanently deleted (wave M3, below).
 * Returns how many rows were newly soft-deleted.
 *
 * Wave M4 guard: if ANY candidate asset is still used by a known
 * field (see src/media/usage.ts), the whole call is refused with a
 * MediaInUseError — deleting it would break the pages referencing
 * its URL. The admin unlinks (or replaces) first, then deletes.
 */
export async function softDeleteMediaAssets(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const candidates = await prisma.mediaAsset.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true, filename: true },
  });
  if (candidates.length > 0) {
    const counts = await getMediaUsageCounts(candidates.map((c) => c.id));
    const blocked = candidates
      .filter((c) => (counts[c.id] ?? 0) > 0)
      .map((c) => ({ id: c.id, filename: c.filename, usageCount: counts[c.id] as number }));
    if (blocked.length > 0) throw new MediaInUseError(blocked);
  }
  const result = await prisma.mediaAsset.updateMany({
    where: { id: { in: ids }, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return result.count;
}

/* ------------------------------------------------------------------ */
/* Trash: restore + permanent delete (wave M3)                         */
/* ------------------------------------------------------------------ */

/** Restore soft-deleted assets (clears deletedAt). Only rows that
 *  are actually in the trash are touched. Returns how many rows
 *  were restored. */
export async function restoreMediaAssets(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await prisma.mediaAsset.updateMany({
    where: { id: { in: ids }, deletedAt: { not: null } },
    data: { deletedAt: null },
  });
  return result.count;
}

/** Storage keys of an asset's renditions, parsed from the variants
 *  Json (same defensive shape check as the M2 merge in
 *  updateMediaAsset). */
function variantKeysOf(variants: unknown): string[] {
  if (typeof variants !== "object" || variants === null) return [];
  const keys: string[] = [];
  for (const variant of Object.values(variants as Record<string, unknown>)) {
    const key = (variant as { key?: unknown } | null)?.key;
    if (typeof key === "string" && key !== "") keys.push(key);
  }
  return keys;
}

export interface PermanentDeleteOutcome {
  id: string;
  filename: string | null;
  ok: boolean;
  /** Storage keys actually deleted (or already absent) this call. */
  deletedKeys: string[];
  /** Keys whose storage delete FAILED — the DB row is kept. */
  failedKeys: { key: string; status: number; message: string }[];
  /** Row-level failure (not found, not in trash, storage
   *  unconfigured) — no storage delete was attempted for the row. */
  error: string | null;
}

/**
 * Permanently delete TRASHED assets: for each, delete the original
 * object + every variant object from storage, then hard-delete the
 * DB row — but ONLY when every object delete succeeded. A partial
 * storage failure keeps the DB row (the outcome lists exactly which
 * keys failed), so the library never claims a deletion storage did
 * not perform; re-running the call retries just the remaining keys
 * (deletes are idempotent). Live (non-trashed) rows are refused:
 * permanent deletion always goes through the trash first.
 */
export async function permanentlyDeleteMediaAssets(
  ids: string[],
): Promise<PermanentDeleteOutcome[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await prisma.mediaAsset.findMany({ where: { id: { in: unique } } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const config = await resolveStorageConfig();
  // Wave M4 guard: an asset whose URL is still referenced by a
  // known field must never be permanently deleted — its storage
  // objects are what those pages load. (A trashed asset can still
  // gain references: the URL keeps working from the trash, and a
  // replace may have honestly skipped some.) Checked per asset;
  // the outcome carries the refusal, the row stays in the trash.
  const usageCounts = await getMediaUsageCounts(unique);

  const outcomes: PermanentDeleteOutcome[] = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) {
      outcomes.push({
        id,
        filename: null,
        ok: false,
        deletedKeys: [],
        failedKeys: [],
        error: "Media asset not found.",
      });
      continue;
    }
    if ((usageCounts[id] ?? 0) > 0) {
      outcomes.push({
        id,
        filename: row.filename,
        ok: false,
        deletedKeys: [],
        failedKeys: [],
        error: `Still in use in ${usageCounts[id]} place(s) — unlink it before permanent deletion.`,
      });
      continue;
    }
    if (row.deletedAt === null) {
      outcomes.push({
        id,
        filename: row.filename,
        ok: false,
        deletedKeys: [],
        failedKeys: [],
        error: "Asset is not in the trash — soft-delete it first.",
      });
      continue;
    }
    if (config === null) {
      outcomes.push({
        id,
        filename: row.filename,
        ok: false,
        deletedKeys: [],
        failedKeys: [],
        error:
          "Storage is not configured; the stored files cannot be deleted, so the library row was kept.",
      });
      continue;
    }
    const keys = [row.storageKey, ...variantKeysOf(row.variants).filter((k) => k !== row.storageKey)];
    const deletedKeys: string[] = [];
    const failedKeys: PermanentDeleteOutcome["failedKeys"] = [];
    for (const key of keys) {
      const result = await deleteStorageObject(config, key);
      if (result.ok) deletedKeys.push(key);
      else failedKeys.push({ key, status: result.status, message: result.message });
    }
    if (failedKeys.length > 0) {
      outcomes.push({ id, filename: row.filename, ok: false, deletedKeys, failedKeys, error: null });
      continue;
    }
    await prisma.mediaAsset.delete({ where: { id } });
    outcomes.push({ id, filename: row.filename, ok: true, deletedKeys, failedKeys: [], error: null });
  }
  return outcomes;
}

/* ------------------------------------------------------------------ */
/* Orphan sweep (wave M3)                                              */
/* ------------------------------------------------------------------ */

export interface MediaOrphanSweepReport {
  /** Bucket objects under `media/` that no DB row (live or trashed)
   *  tracks as an original or a variant. */
  orphanedObjects: { key: string; sizeBytes: number }[];
  /** DB rows whose ORIGINAL object is absent from the bucket. */
  missingObjects: { assetId: string; filename: string; storageKey: string; trashed: boolean }[];
  counts: {
    bucketObjects: number;
    trackedKeys: number;
    liveAssets: number;
    trashedAssets: number;
    orphaned: number;
    missing: number;
  };
}

export type MediaOrphanSweepResult =
  | { ok: true; report: MediaOrphanSweepReport }
  | { ok: false; code: "STORAGE_NOT_CONFIGURED" | "STORAGE_ERROR"; message: string };

/**
 * Compare the bucket's `media/` prefix against every key the DB
 * tracks (originals + variant keys, live + trashed rows). Report
 * ONLY — this function deletes nothing. Other prefixes (products/,
 * reviews/, digital/) belong to other pipelines and are out of
 * scope here. Fail-closed: unconfigured storage or a failed list
 * returns an honest error, never an empty "all clean" report.
 */
export async function sweepMediaOrphans(): Promise<MediaOrphanSweepResult> {
  const config = await resolveStorageConfig();
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message:
        "Storage is not configured; the bucket cannot be checked. Set up R2/S3 storage in Admin > Settings first.",
    };
  }
  const listed = await listStorageObjects(config, "media/");
  if (!listed.ok) {
    return { ok: false, code: "STORAGE_ERROR", message: listed.message };
  }
  const rows = await prisma.mediaAsset.findMany({
    select: { id: true, filename: true, storageKey: true, variants: true, deletedAt: true },
  });
  const tracked = new Set<string>();
  for (const row of rows) {
    tracked.add(row.storageKey);
    for (const key of variantKeysOf(row.variants)) tracked.add(key);
  }
  const bucketKeys = new Set(listed.objects.map((o) => o.key));
  const orphanedObjects = listed.objects.filter((o) => !tracked.has(o.key));
  const missingObjects = rows
    // Wave M9: rows under the `private/` prefix are outside this
    // sweep's scope (it lists `media/` only) — without this filter
    // every private asset would falsely report as missing.
    .filter((row) => row.storageKey.startsWith("media/") && !bucketKeys.has(row.storageKey))
    .map((row) => ({
      assetId: row.id,
      filename: row.filename,
      storageKey: row.storageKey,
      trashed: row.deletedAt !== null,
    }));
  return {
    ok: true,
    report: {
      orphanedObjects,
      missingObjects,
      counts: {
        bucketObjects: listed.objects.length,
        trackedKeys: tracked.size,
        liveAssets: rows.filter((r) => r.deletedAt === null).length,
        trashedAssets: rows.filter((r) => r.deletedAt !== null).length,
        orphaned: orphanedObjects.length,
        missing: missingObjects.length,
      },
    },
  };
}

export interface OrphanDeleteOutcome {
  key: string;
  ok: boolean;
  status: number;
  message: string | null;
}

export type DeleteOrphanedObjectsResult =
  | { ok: true; outcomes: OrphanDeleteOutcome[] }
  | { ok: false; code: "STORAGE_NOT_CONFIGURED" | "STORAGE_ERROR"; message: string };

/** Hard cap per call — the UI sends the keys the admin confirmed
 *  from a fresh sweep report. */
export const MAX_ORPHAN_DELETE_KEYS = 200;

/**
 * Delete bucket objects the admin confirmed from a sweep report.
 * The orphan set is RE-COMPUTED server-side at delete time: a key
 * is deleted only if it is STILL untracked (a row created since
 * the report, or a key that was never orphaned, is refused — the
 * report alone never authorises a deletion). Keys outside the
 * `media/` prefix are refused outright.
 */
export async function deleteOrphanedObjects(keys: string[]): Promise<DeleteOrphanedObjectsResult> {
  const unique = [...new Set(keys)].slice(0, MAX_ORPHAN_DELETE_KEYS);
  const sweep = await sweepMediaOrphans();
  if (!sweep.ok) return sweep;
  const config = await resolveStorageConfig();
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message:
        "Storage is not configured; the stored files cannot be deleted.",
    };
  }
  const stillOrphaned = new Set(sweep.report.orphanedObjects.map((o) => o.key));
  const outcomes: OrphanDeleteOutcome[] = [];
  for (const key of unique) {
    if (!key.startsWith("media/") || key.includes("..")) {
      outcomes.push({ key, ok: false, status: 0, message: "Key is outside the media prefix — refused." });
      continue;
    }
    if (!stillOrphaned.has(key)) {
      outcomes.push({
        key,
        ok: false,
        status: 0,
        message: "Key is no longer orphaned (tracked by the library or already absent) — skipped.",
      });
      continue;
    }
    const result = await deleteStorageObject(config, key);
    outcomes.push(
      result.ok
        ? { key, ok: true, status: 204, message: null }
        : { key, ok: false, status: result.status, message: result.message },
    );
  }
  return { ok: true, outcomes };
}

/* ------------------------------------------------------------------ */
/* Private downloads (wave M9)                                         */
/* ------------------------------------------------------------------ */

/** Presigned GET lifetime for private downloads: 10 minutes — long
 *  enough for a browser redirect + download start, short enough
 *  that a leaked link dies quickly. */
export const PRIVATE_DOWNLOAD_EXPIRES_SECONDS = 600;

export type PrivateDownloadResult =
  | { ok: true; asset: MediaAssetRow; downloadUrl: string; expiresInSeconds: number }
  | { ok: false; code: "NOT_FOUND" | "NOT_PRIVATE" | "VARIANT_NOT_FOUND" | "STORAGE_NOT_CONFIGURED"; message: string };

/**
 * Resolve one private asset (or one of its renditions) to a
 * short-lived presigned GET URL. AUTHORIZATION IS THE CALLER'S
 * JOB — this function only answers "does this private asset exist
 * and where do its bytes live"; the route must have authorized the
 * requester for THIS asset before calling it. Trashed rows and
 * public rows both refuse: the private route serves private,
 * live assets only.
 */
export async function resolvePrivateMediaDownload(
  assetId: string,
  variant?: string | null,
): Promise<PrivateDownloadResult> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: assetId } });
  if (!asset || asset.deletedAt !== null) {
    return { ok: false, code: "NOT_FOUND", message: "Media asset not found." };
  }
  if (asset.visibility !== "private") {
    return { ok: false, code: "NOT_PRIVATE", message: "Media asset is not private." };
  }
  let key = asset.storageKey;
  if (variant) {
    if (variant !== "thumb" && variant !== "medium" && variant !== "large") {
      return { ok: false, code: "VARIANT_NOT_FOUND", message: "Unknown variant." };
    }
    const variants = asset.variants;
    const entry =
      typeof variants === "object" && variants !== null
        ? (variants as Record<string, unknown>)[variant]
        : undefined;
    const variantKey = (entry as { key?: unknown } | null)?.key;
    if (typeof variantKey !== "string" || variantKey === "") {
      return { ok: false, code: "VARIANT_NOT_FOUND", message: "This asset has no such rendition." };
    }
    key = variantKey;
  }
  const config = await resolveStorageConfig();
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message: "Storage is not configured; the file cannot be downloaded right now.",
    };
  }
  return {
    ok: true,
    asset,
    downloadUrl: presignGetObject({ config, key, expiresInSeconds: PRIVATE_DOWNLOAD_EXPIRES_SECONDS }),
    expiresInSeconds: PRIVATE_DOWNLOAD_EXPIRES_SECONDS,
  };
}

/** The live-or-trashed private asset behind one storage key, or
 *  null. Used by owner-context authorization (wave M9 vendor KYC):
 *  a VendorDocument stores the asset's storageKey, and the private
 *  route checks the document → key → asset chain per request. */
export async function findMediaAssetByStorageKey(storageKey: string): Promise<MediaAssetRow | null> {
  if (!storageKey) return null;
  return prisma.mediaAsset.findUnique({ where: { storageKey } });
}

/** One asset row by id (any state), or null — the private route
 *  loads the row first so it can authorize against the asset's
 *  storageKey before resolving any download URL. */
export async function getMediaAssetRow(id: string): Promise<MediaAssetRow | null> {
  if (!id) return null;
  return prisma.mediaAsset.findUnique({ where: { id } });
}
