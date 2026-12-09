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
 * Deletion is SOFT (deletedAt) and deliberately does NOT delete the
 * storage object: no delete signer exists in media-server.ts, so the
 * object stays in the bucket until an operator removes it manually.
 * A soft-deleted row disappears from every list immediately.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  createMediaUploads,
  isStoreMediaUrl,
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
  action: "media.upload" | "media.update" | "media.delete";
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
}

export async function listMediaAssets(input: ListMediaAssetsInput): Promise<{
  items: MediaAssetRow[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(input.pageSize ?? 24)));
  const where: MediaAssetWhere = { deletedAt: null };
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
      orderBy: { createdAt: "desc" },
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
 * deleted — no delete signer exists (see the module header) — so the
 * bytes remain in the bucket for manual operator cleanup.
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
