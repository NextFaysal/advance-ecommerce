/**
 * Media Library client upload helper (wave W1) — BROWSER only.
 *
 * Per file: prepare the original (prepareLibraryOriginal — the
 * merchant's bytes untouched at/under 4 MB; over that, a WebP 0.85
 * re-encode capped at 2048px, wave M2), generate thumb (<=320) +
 * medium (<=800) + large (<=1600) WebP renditions client-side
 * (makeRendition — the server never receives bytes, so renditions
 * cannot be made server-side), request ONE ticket batch covering
 * original + renditions, PUT each part straight to storage with XHR
 * progress, then confirm the asset so the server persists its
 * MediaAsset row.
 *
 * PDFs upload as originals only (no renditions, no dimensions).
 * A failure on one file never kills the batch: every file resolves
 * to its own { ok, asset | error } result.
 */
import {
  makeRendition,
  prepareLibraryOriginal,
  type PreparedImageUpload,
} from "@/lib/prepare-image-upload";
import {
  MEDIA_VARIANT_KINDS,
  MEDIA_VARIANT_MAX_EDGE,
  type MediaVariantKind,
  type MediaVariantSet,
} from "./variants";

export interface MediaLibraryAsset {
  id: string;
  storageKey: string;
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altText: string | null;
  title: string | null;
  caption: string | null;
  folder: string | null;
  variants: MediaVariantSet | null;
  /** Focal point (wave M1): 0..1 fractions, null = unset (centre). */
  focalX: number | null;
  focalY: number | null;
  hash: string | null;
  createdAt: string;
  updatedAt: string;
  /** Wave M3: soft-delete timestamp; null = live in the library,
   *  a date = the asset is in the trash. */
  deletedAt: string | null;
}

export interface MediaUploadFileResult {
  ok: boolean;
  /** The source file's name, for UI correlation. */
  filename: string;
  asset?: MediaLibraryAsset;
  error?: string;
}

export interface MediaUploadProgress {
  filename: string;
  /** 0..100 across all of this file's parts (original + renditions). */
  percent: number;
}

interface UploadTicket {
  filename: string;
  contentType: string;
  sizeBytes: number;
  key: string;
  uploadUrl: string;
  publicUrl: string;
  expiresInSeconds: number;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

async function sha256Hex(file: File): Promise<string | null> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

async function imageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      return { width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/** PUT one prepared part at its presigned URL; resolves false on any
 *  non-2xx / network failure instead of rejecting (the caller decides
 *  whether the part is essential). Mirrors product-editor's
 *  putFileWithProgress. */
function putWithProgress(
  prepared: PreparedImageUpload,
  ticket: UploadTicket,
  onLoaded: (loadedBytes: number) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", ticket.uploadUrl);
    xhr.setRequestHeader("Content-Type", prepared.contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onLoaded(event.loaded);
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.onabort = () => resolve(false);
    xhr.send(prepared.body);
  });
}

interface PreparedPart {
  prepared: PreparedImageUpload;
  kind: "original" | MediaVariantKind;
  /** Rendition width in px (for the variants record); 0 for originals. */
  width: number;
}

async function uploadOneFile(
  file: File,
  folder: string | null,
  onProgress?: (progress: MediaUploadProgress) => void,
  meta?: { title?: string | null; altText?: string | null },
): Promise<MediaUploadFileResult> {
  const fail = (error: string): MediaUploadFileResult => ({ ok: false, filename: file.name, error });
  try {
    const isImage = IMAGE_TYPES.has(file.type);
    const parts: PreparedPart[] = [];
    let width: number | null = null;
    let height: number | null = null;

    if (isImage) {
      const original = await prepareLibraryOriginal(file);
      parts.push({ prepared: original, kind: "original", width: 0 });
      // Dimensions describe the PREPARED original (what is actually
      // stored): derive them from its own decode, and rendition
      // widths from the same numbers with makeRendition's scale rule
      // (both preparations scale uniformly, so the widths match the
      // renditions generated from the source file exactly).
      const dims = await imageDimensions(new File([original.body], original.name, { type: original.contentType }));
      if (dims) {
        width = dims.width;
        height = dims.height;
      }
      const stem = original.name.replace(/\.[^.]+$/, "") || "image";
      for (const kind of MEDIA_VARIANT_KINDS) {
        const maxEdge = MEDIA_VARIANT_MAX_EDGE[kind];
        const rendition = await makeRendition(file, maxEdge);
        if (!rendition) continue;
        const ext = rendition.contentType === "image/png" ? "png" : "webp";
        const renditionWidth =
          dims && Math.max(dims.width, dims.height) > 0
            ? Math.max(1, Math.round(dims.width * Math.min(1, maxEdge / Math.max(dims.width, dims.height))))
            : maxEdge;
        parts.push({
          prepared: { ...rendition, name: `${stem}-${kind}.${ext}` },
          kind,
          width: renditionWidth,
        });
      }
    } else {
      parts.push({
        prepared: { body: file, name: file.name, contentType: file.type, sizeBytes: file.size },
        kind: "original",
        width: 0,
      });
    }

    const hash = await sha256Hex(file);

    // ONE ticket batch for this file's original + renditions.
    const ticketRes = await fetch("/api/v1/admin/media/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folder,
        files: parts.map((part) => ({
          filename: part.prepared.name,
          contentType: part.prepared.contentType,
          sizeBytes: part.prepared.sizeBytes,
          ...(part.kind === "original"
            ? {}
            : { variantOf: parts[0]?.prepared.name, variant: part.kind }),
        })),
      }),
    });
    const ticketPayload = (await ticketRes.json().catch(() => ({}))) as {
      data?: { uploads?: UploadTicket[] };
      error?: { code?: string; message?: string };
    };
    if (!ticketRes.ok) {
      return fail(ticketPayload.error?.message ?? "Upload could not be started.");
    }
    const tickets = ticketPayload.data?.uploads ?? [];
    if (tickets.length !== parts.length) return fail("Upload ticket mismatch.");

    // PUT every part; the original is essential, a failed rendition
    // only drops that variant from the confirmed asset.
    const totalBytes = parts.reduce((sum, p) => sum + p.prepared.sizeBytes, 0);
    const loadedByPart = new Array<number>(parts.length).fill(0);
    const putResults = await Promise.all(
      parts.map((part, idx) => {
        const ticket = tickets[idx] as UploadTicket;
        return putWithProgress(part.prepared, ticket, (loaded) => {
          loadedByPart[idx] = loaded;
          if (onProgress && totalBytes > 0) {
            const loadedTotal = loadedByPart.reduce((a, b) => a + b, 0);
            onProgress({ filename: file.name, percent: Math.round((loadedTotal / totalBytes) * 100) });
          }
        });
      }),
    );
    if (!putResults[0]) return fail("Storage upload failed for the original file.");

    const originalTicket = tickets[0] as UploadTicket;
    const variants: NonNullable<MediaLibraryAsset["variants"]> = {};
    parts.forEach((part, idx) => {
      if (part.kind === "original" || !putResults[idx]) return;
      const ticket = tickets[idx] as UploadTicket;
      variants[part.kind] = { key: ticket.key, url: ticket.publicUrl, width: part.width };
    });

    const confirmRes = await fetch("/api/v1/admin/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assets: [
          {
            storageKey: originalTicket.key,
            url: originalTicket.publicUrl,
            // The STORED original's name: the source name when the
            // bytes are untouched, the .webp name when the >4 MB
            // re-encode produced them (wave M2).
            filename: parts[0]?.prepared.name ?? file.name,
            mimeType: parts[0]?.prepared.contentType ?? file.type,
            sizeBytes: parts[0]?.prepared.sizeBytes ?? file.size,
            width,
            height,
            folder,
            ...(meta?.title !== undefined ? { title: meta.title } : {}),
            ...(meta?.altText !== undefined ? { altText: meta.altText } : {}),
            variants: Object.keys(variants).length > 0 ? variants : null,
            hash,
          },
        ],
      }),
    });
    const confirmPayload = (await confirmRes.json().catch(() => ({}))) as {
      data?: { assets?: MediaLibraryAsset[] };
      error?: { message?: string };
    };
    if (!confirmRes.ok) {
      return fail(confirmPayload.error?.message ?? "Upload saved to storage but could not be registered.");
    }
    const asset = confirmPayload.data?.assets?.[0];
    if (!asset) return fail("Upload registered without an asset record.");
    return { ok: true, filename: file.name, asset };
  } catch {
    return fail("Upload failed unexpectedly.");
  }
}

/**
 * Upload files into the media library. Files are processed
 * independently and in parallel; the returned array lines up with the
 * input order, one result per file.
 */
export async function uploadFilesToLibrary(
  files: File[],
  options: {
    folder?: string | null;
    onProgress?: (progress: MediaUploadProgress) => void;
    /** Metadata persisted on the confirmed asset(s) — used by the
     *  image editor (wave M1) so a derived asset is born titled
     *  "<original> (edited)" instead of untitled. */
    meta?: { title?: string | null; altText?: string | null };
  } = {},
): Promise<MediaUploadFileResult[]> {
  const folder = options.folder ?? null;
  return Promise.all(files.map((file) => uploadOneFile(file, folder, options.onProgress, options.meta)));
}

/* ------------------------------------------------------------------ */
/* Variant regeneration (wave M2)                                      */
/* ------------------------------------------------------------------ */

export interface RegenerateVariantsResult {
  ok: boolean;
  /** The asset after the variants merge (present on success). */
  asset?: MediaLibraryAsset;
  error?: string;
}

/**
 * Generate the renditions an EXISTING image asset is missing (in
 * practice the `large` added in wave M2, for assets uploaded before
 * it existed): fetch the stored original, re-render the missing
 * kinds client-side (makeRendition — same generator as uploads),
 * mint rendition tickets against the asset's own storage key
 * (variantOfKey; the server verifies the key belongs to a live
 * asset and derives the rendition keys itself), PUT them, then
 * PATCH the merged variants onto the asset. Reading the original
 * cross-origin needs the bucket's CORS to allow GETs from this
 * origin — the same requirement the M1 editor already has; a
 * blocked read resolves to an honest error, never a fake success.
 */
export async function regenerateMissingVariants(
  asset: MediaLibraryAsset,
): Promise<RegenerateVariantsResult> {
  const fail = (error: string): RegenerateVariantsResult => ({ ok: false, error });
  try {
    if (!IMAGE_TYPES.has(asset.mimeType)) return fail("Only image assets have renditions.");
    const missing = MEDIA_VARIANT_KINDS.filter((kind) => !asset.variants?.[kind]);
    if (missing.length === 0) return fail("This asset already has every rendition.");

    const originalRes = await fetch(asset.url);
    if (!originalRes.ok) return fail("The stored original could not be read.");
    const blob = await originalRes.blob();
    const file = new File([blob], asset.filename, { type: asset.mimeType });
    const dims =
      asset.width && asset.height
        ? { width: asset.width, height: asset.height }
        : await imageDimensions(file);

    const parts: PreparedPart[] = [];
    const stem = asset.filename.replace(/\.[^.]+$/, "") || "image";
    for (const kind of missing) {
      const maxEdge = MEDIA_VARIANT_MAX_EDGE[kind];
      const rendition = await makeRendition(file, maxEdge);
      if (!rendition) continue;
      const ext = rendition.contentType === "image/png" ? "png" : "webp";
      const renditionWidth =
        dims && Math.max(dims.width, dims.height) > 0
          ? Math.max(1, Math.round(dims.width * Math.min(1, maxEdge / Math.max(dims.width, dims.height))))
          : maxEdge;
      parts.push({
        prepared: { ...rendition, name: `${stem}-${kind}.${ext}` },
        kind,
        width: renditionWidth,
      });
    }
    if (parts.length === 0) return fail("No rendition could be generated for this image.");

    const ticketRes = await fetch("/api/v1/admin/media/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folder: asset.folder,
        files: parts.map((part) => ({
          filename: part.prepared.name,
          contentType: part.prepared.contentType,
          sizeBytes: part.prepared.sizeBytes,
          variantOfKey: asset.storageKey,
          variant: part.kind,
        })),
      }),
    });
    const ticketPayload = (await ticketRes.json().catch(() => ({}))) as {
      data?: { uploads?: UploadTicket[] };
      error?: { message?: string };
    };
    if (!ticketRes.ok) {
      return fail(ticketPayload.error?.message ?? "Upload could not be started.");
    }
    const tickets = ticketPayload.data?.uploads ?? [];
    if (tickets.length !== parts.length) return fail("Upload ticket mismatch.");

    const putResults = await Promise.all(
      parts.map((part, idx) => putWithProgress(part.prepared, tickets[idx] as UploadTicket, () => {})),
    );
    if (putResults.some((ok) => !ok)) return fail("Storage upload failed for a rendition.");

    const newVariants: MediaVariantSet = {};
    parts.forEach((part, idx) => {
      if (part.kind === "original") return;
      const ticket = tickets[idx] as UploadTicket;
      newVariants[part.kind] = { key: ticket.key, url: ticket.publicUrl, width: part.width };
    });

    const patchRes = await fetch(`/api/v1/admin/media/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variants: newVariants }),
    });
    const patchPayload = (await patchRes.json().catch(() => ({}))) as {
      data?: { asset?: MediaLibraryAsset };
      error?: { message?: string };
    };
    if (!patchRes.ok) {
      return fail(patchPayload.error?.message ?? "The renditions were uploaded but could not be registered.");
    }
    return { ok: true, asset: patchPayload.data?.asset };
  } catch {
    return fail("Variant generation failed unexpectedly.");
  }
}
