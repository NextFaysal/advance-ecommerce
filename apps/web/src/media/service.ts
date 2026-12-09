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
 */
import { prisma } from "@advance-ecommerce/db";
import {
  createMediaUploads,
  deleteStorageObject,
  isStoreMediaUrl,
  listStorageObjects,
  mediaPublicUrl,
  resolveStorageConfig,
  type CreateUploadsResult,
  type MediaUploadFileRequest,
} from "@/catalog/media-server";

export type { CreateUploadsResult, MediaUploadFileRequest };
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
    | "media.orphan_delete";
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
  return createMediaUploads(input);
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
  if (!input.storageKey.startsWith("media/") || input.storageKey.includes("..")) {
    throw new MediaValidationError(`Invalid storage key: ${input.storageKey}`);
  }
  if (!(await isStoreMediaUrl(input.url)) || input.url !== mediaPublicUrl(config, input.storageKey)) {
    throw new MediaValidationError("Asset URL does not belong to this store's media storage.");
  }
  const variants: Record<string, MediaVariantInput> = {};
  for (const [name, variant] of Object.entries(input.variants ?? {})) {
    if (!variant) continue;
    if (
      !variant.key.startsWith("media/") ||
      variant.url !== mediaPublicUrl(config, variant.key) ||
      !Number.isInteger(variant.width) ||
      variant.width <= 0
    ) {
      throw new MediaValidationError(`Invalid ${name} variant for media asset.`);
    }
    variants[name] = { key: variant.key, url: variant.url, width: variant.width };
  }
  const hash =
    typeof input.hash === "string" && /^[a-f0-9]{64}$/i.test(input.hash) ? input.hash.toLowerCase() : null;

  return prisma.mediaAsset.create({
    data: {
      storageKey: input.storageKey,
      url: input.url,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      width: input.width ?? null,
      height: input.height ?? null,
      altText: input.altText ?? null,
      title: input.title ?? null,
      caption: input.caption ?? null,
      folder: input.folder ?? null,
      variants: Object.keys(variants).length > 0 ? variants : undefined,
      hash,
      uploadedById: input.uploadedById ?? null,
    },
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
        !variant.key.startsWith("media/") ||
        variant.key.includes("..") ||
        variant.url !== mediaPublicUrl(config, variant.key) ||
        !Number.isInteger(variant.width) ||
        variant.width <= 0
      ) {
        throw new MediaValidationError(`Invalid ${name} variant for media asset.`);
      }
      merged[name] = { key: variant.key, url: variant.url, width: variant.width };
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

/**
 * Soft-delete assets (sets deletedAt). Storage objects are NOT
 * deleted at this step — the row lands in the trash, from where it
 * can be restored or permanently deleted (wave M3, below).
 * Returns how many rows were newly soft-deleted.
 */
export async function softDeleteMediaAssets(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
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
    .filter((row) => !bucketKeys.has(row.storageKey))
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
