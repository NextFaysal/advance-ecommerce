/**
 * Client-side image preparation for presigned uploads — shared by the
 * admin product editor (app/admin/products/product-editor.tsx, where
 * this helper was born in the perf wave of 2026-12-06) and the public
 * review form (src/reviews/components/ReviewForm.tsx, Wave D).
 *
 * Downscale BEFORE the presign step: decode, cap the long edge at
 * 1600px and re-encode as WebP (quality 0.85) — phone photos are
 * routinely 4000px+ and several MB, and every surface renders them at
 * a fraction of that. PNG sources keep their alpha (canvas + WebP
 * both carry it); when the WebP encode fails for a PNG, the resize is
 * re-encoded as PNG instead. ANY failure — decode error, no canvas,
 * an encode that comes back empty or no smaller than the original
 * when nothing was resized — falls back to the ORIGINAL file
 * untouched, so this can never break an upload that works today. The
 * returned name/contentType/size describe the RETURNED bytes, so the
 * presigned key (derived server-side from the sent filename) and the
 * signed Content-Type/Content-Length always match what is actually
 * PUT.
 *
 * Browser-only: touches createImageBitmap / document, but only when
 * called — importing the module server-side is harmless.
 */

/** One file prepared for a presigned image PUT: the bytes to send
 *  plus the metadata the presign step must sign for them. */
export interface PreparedImageUpload {
  body: Blob;
  name: string;
  contentType: string;
  sizeBytes: number;
}

const IMAGE_RESIZE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const IMAGE_MAX_EDGE_PX = 1600;

/**
 * Media Library rendition (wave W1): render ONE scaled WebP copy of
 * an image — thumb (maxEdge 320) / medium (maxEdge 800) — for the
 * library's client-side variant generation. Unlike
 * prepareImageForUpload this NEVER falls back to the original file:
 * a rendition that cannot be produced returns null and the caller
 * simply uploads the asset without that variant. An image already
 * smaller than maxEdge is still re-encoded at its natural size (the
 * library wants a real WebP rendition file, not the original bytes
 * under a variant key). The returned name is `<stem>.webp`; callers
 * rename per variant before presigning. An optional `decorate` hook
 * (wave M6) can paint onto the scaled canvas before encoding — that
 * is how the media watermark reaches medium/large renditions.
 */
/**
 * Post-draw hook for {@link makeRendition} (media watermark, wave
 * M6): runs on the scaled canvas AFTER the image is drawn and BEFORE
 * encoding, so whatever it paints is baked into the rendition bytes.
 * It receives the rendition's own pixel dimensions.
 */
export type RenditionDecorate = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) => void | Promise<void>;

export async function makeRendition(
  file: File,
  maxEdge: number,
  options?: { decorate?: RenditionDecorate },
): Promise<PreparedImageUpload | null> {
  try {
    if (!IMAGE_RESIZE_TYPES.has(file.type)) return null;
    const bitmap = await createImageBitmap(file);
    try {
      const longEdge = Math.max(bitmap.width, bitmap.height);
      if (longEdge === 0) return null;
      const scale = Math.min(1, maxEdge / longEdge);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      if (options?.decorate) {
        // A failing decoration (e.g. a watermark mark that will not
        // paint) must never lose the rendition itself — the plain
        // rendition is encoded instead.
        try {
          await options.decorate(ctx, width, height);
        } catch {
          /* unmarked rendition still returned */
        }
      }
      const encode = (type: string, quality?: number): Promise<Blob | null> =>
        new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      let blob = await encode("image/webp", 0.82);
      let contentType = "image/webp";
      if (!blob && file.type === "image/png") {
        blob = await encode("image/png");
        contentType = "image/png";
      }
      if (!blob) return null;
      const stem = file.name.replace(/\.[^.]+$/, "") || "image";
      const ext = contentType === "image/png" ? "png" : "webp";
      return { body: blob, name: `${stem}.${ext}`, contentType, sizeBytes: blob.size };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Media Library originals (wave M2)                                   */
/* ------------------------------------------------------------------ */

/**
 * Media Library originals follow a different rule from the product
 * editor's: the library is an ASSET STORE, so the stored original
 * should stay the file the merchant actually picked (the M1 editor
 * derives new assets from it — a pre-downscaled original would cap
 * every edit). Only a genuinely huge original is re-encoded:
 * sources over this threshold are re-encoded as WebP (quality
 * {@link LIBRARY_ORIGINAL_RE_ENCODE_QUALITY}) with the long edge
 * capped at {@link LIBRARY_ORIGINAL_MAX_EDGE_PX}. 4 MB sits safely
 * under the 5 MB signed-PUT cap, so a byte-identical upload can
 * never be rejected for size.
 */
export const LIBRARY_ORIGINAL_RE_ENCODE_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const LIBRARY_ORIGINAL_MAX_EDGE_PX = 2048;
export const LIBRARY_ORIGINAL_RE_ENCODE_QUALITY = 0.85;

/**
 * Prepare a Media Library ORIGINAL (wave M2):
 *  - file at/under the threshold (or not a resizable image type):
 *    the original bytes, untouched — name/type/size are the file's.
 *  - file over the threshold: decode, cap the long edge at 2048px,
 *    re-encode as WebP 0.85 (PNG sources keep PNG when the WebP
 *    encode fails, same discipline as prepareImageForUpload). The
 *    name's extension follows the encoded bytes. ANY failure — or a
 *    re-encode that comes back no smaller than the source — falls
 *    back to the untouched original, so this can never make an
 *    upload worse or break one that works today.
 */
export async function prepareLibraryOriginal(file: File): Promise<PreparedImageUpload> {
  const original: PreparedImageUpload = {
    body: file,
    name: file.name,
    contentType: file.type,
    sizeBytes: file.size,
  };
  if (file.size <= LIBRARY_ORIGINAL_RE_ENCODE_THRESHOLD_BYTES) return original;
  try {
    if (!IMAGE_RESIZE_TYPES.has(file.type)) return original;
    const bitmap = await createImageBitmap(file);
    try {
      const longEdge = Math.max(bitmap.width, bitmap.height);
      if (longEdge === 0) return original;
      const scale = Math.min(1, LIBRARY_ORIGINAL_MAX_EDGE_PX / longEdge);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return original;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const encode = (type: string, quality?: number): Promise<Blob | null> =>
        new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      let blob = await encode("image/webp", LIBRARY_ORIGINAL_RE_ENCODE_QUALITY);
      let contentType = "image/webp";
      if (!blob && file.type === "image/png") {
        blob = await encode("image/png");
        contentType = "image/png";
      }
      if (!blob || blob.size >= file.size) return original;
      const stem = file.name.replace(/\.[^.]+$/, "") || "image";
      const ext = contentType === "image/png" ? "png" : "webp";
      return { body: blob, name: `${stem}.${ext}`, contentType, sizeBytes: blob.size };
    } finally {
      bitmap.close();
    }
  } catch {
    return original;
  }
}

export async function prepareImageForUpload(file: File): Promise<PreparedImageUpload> {
  const original: PreparedImageUpload = {
    body: file,
    name: file.name,
    contentType: file.type,
    sizeBytes: file.size,
  };
  try {
    if (!IMAGE_RESIZE_TYPES.has(file.type)) return original;
    const bitmap = await createImageBitmap(file);
    try {
      const longEdge = Math.max(bitmap.width, bitmap.height);
      if (longEdge === 0) return original;
      const scale = Math.min(1, IMAGE_MAX_EDGE_PX / longEdge);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return original;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const encode = (type: string, quality?: number): Promise<Blob | null> =>
        new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      let blob = await encode("image/webp", 0.85);
      let contentType = "image/webp";
      if (!blob && file.type === "image/png") {
        // WebP encode failed for a PNG source: keep the format (and
        // its transparency) rather than flattening to JPEG.
        blob = await encode("image/png");
        contentType = "image/png";
      }
      if (!blob) return original;
      // Nothing was resized and the re-encode is no smaller — the
      // original bytes are the better upload.
      if (scale === 1 && blob.size >= file.size) return original;
      const stem = file.name.replace(/\.[^.]+$/, "") || "image";
      const ext = contentType === "image/png" ? "png" : "webp";
      return { body: blob, name: `${stem}.${ext}`, contentType, sizeBytes: blob.size };
    } finally {
      bitmap.close();
    }
  } catch {
    return original;
  }
}
