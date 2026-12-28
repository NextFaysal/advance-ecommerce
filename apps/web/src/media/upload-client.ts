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
 * PDFs and other files upload as originals only (no renditions).
 * Videos (wave M7) upload as originals too — NO transcoding exists
 * anywhere in the pipeline, the bytes are stored and served exactly
 * as supplied — plus a poster frame the client captures from the
 * video itself (stored as the thumb/medium renditions, so grids and
 * galleries show the frame) and the duration/dimensions read from
 * the file's own metadata. A failure on one file never kills the
 * batch: every file resolves to its own { ok, asset | error }
 * result.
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
import { fetchMediaWatermarkConfig, watermarkDecoratorFor } from "./watermark";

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
  /** Video duration in seconds (wave M7), read client-side from the
   *  file's metadata at upload; null for non-videos and for videos
   *  whose metadata could not be read. */
  durationSeconds: number | null;
  hash: string | null;
  createdAt: string;
  updatedAt: string;
  /** Wave M3: soft-delete timestamp; null = live in the library,
   *  a date = the asset is in the trash. */
  deletedAt: string | null;
  /** Wave M9: "private" assets live under the storage `private/`
   *  prefix and their url is the authenticated app route
   *  (/api/v1/media/private/<id>), never a bucket URL. */
  visibility: "public" | "private";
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
/** Video types the library accepts (wave M7) — the formats browsers
 *  can actually play, because nothing is transcoded server-side. */
const VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);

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

/**
 * The SHA-256 the upload flow would store for this file (wave M5) —
 * used by the library to check for duplicates BEFORE uploading.
 * Null when the browser cannot compute one (non-secure context);
 * the duplicate check is then skipped, never faked.
 */
export async function computeFileHash(file: File): Promise<string | null> {
  return sha256Hex(file);
}

/**
 * Live library assets whose stored hash equals `hash` (wave M5) —
 * the data behind the "already in library" prompt. The stored hash
 * is client-supplied and unverifiable, so matches are HINTS for the
 * admin to decide on, never proof of identical bytes. Any failure
 * resolves to an empty list: a failed lookup must not block an
 * upload, it just skips the prompt.
 */
export async function fetchMediaByHash(hash: string): Promise<MediaLibraryAsset[]> {
  try {
    const res = await fetch(`/api/v1/admin/media/by-hash?hash=${encodeURIComponent(hash)}`);
    if (!res.ok) return [];
    const body = (await res.json().catch(() => ({}))) as { data?: { assets?: MediaLibraryAsset[] } };
    return body.data?.assets ?? [];
  } catch {
    return [];
  }
}

interface VideoPosterCapture {
  /** The captured frame at the video's natural size (WebP, PNG
   *  fallback) — renditions are generated FROM this via makeRendition. */
  poster: File;
  width: number;
  height: number;
  durationSeconds: number | null;
}

/**
 * Capture a poster frame + metadata from a video file (wave M7):
 * load the file into an off-DOM <video>, read duration/dimensions
 * from its metadata, seek to ~1s (the first frame for very short
 * clips) and draw that frame to a canvas. Any failure — an
 * undecodable codec, a metadata timeout — resolves null and the
 * upload simply proceeds without a poster (the library then shows
 * the plain file tile); it never blocks or fakes a poster.
 */
function captureVideoPoster(file: File): Promise<VideoPosterCapture | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (value: VideoPosterCapture | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 15000);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => finish(null);
    video.onloadedmetadata = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      if (!width || !height) {
        finish(null);
        return;
      }
      const draw = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            finish(null);
            return;
          }
          ctx.drawImage(video, 0, 0, width, height);
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                finish(null);
                return;
              }
              const stem = file.name.replace(/\.[^.]+$/, "") || "video";
              const ext = blob.type === "image/png" ? "png" : "webp";
              finish({
                poster: new File([blob], `${stem}-poster.${ext}`, { type: blob.type }),
                width,
                height,
                durationSeconds: duration,
              });
            },
            "image/webp",
            0.85,
          );
        } catch {
          finish(null);
        }
      };
      if (duration !== null && duration > 2) {
        video.onseeked = draw;
        try {
          video.currentTime = 1;
        } catch {
          finish(null);
        }
      } else if (video.readyState >= 2) {
        draw();
      } else {
        video.onloadeddata = draw;
      }
    };
    video.src = objectUrl;
  });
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

export type StoragePutOutcome = { ok: true } | { ok: false; error: string };

/** Extract <Code>/<Message> from an S3/R2 XML error body (wave H1). */
function parseStorageXmlError(body: string): { code?: string; message?: string } {
  const code = /<Code>([\s\S]*?)<\/Code>/.exec(body)?.[1]?.trim();
  const message = /<Message>([\s\S]*?)<\/Message>/.exec(body)?.[1]?.trim();
  return { code: code?.slice(0, 80), message: message?.slice(0, 300) };
}

/**
 * Human, bilingual description of a failed direct-to-storage PUT
 * (wave H1). A status-0 / network failure in the browser almost
 * always means the bucket CORS policy does not allow this origin —
 * name that first instead of the old generic failure. A real HTTP
 * response carries the storage XML code/message so a 403
 * (token permission / signature) is distinguishable from CORS.
 */
export function describeStoragePutFailure(status: number, body = ""): string {
  if (status === 0) {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return (
      `স্টোরেজে আপলোড পৌঁছায়নি (নেটওয়ার্ক/CORS ব্লক) — সম্ভবত R2 bucket-এর CORS policy-তে এই সাইটের origin (${origin}) allow করা নেই। ` +
      `Cloudflare R2 > bucket > Settings > CORS-এ PUT/GET allow করুন (Admin > Settings > Integrations > R2 card-এ তৈরি policy আছে)। ` +
      `/ Storage upload never reached the bucket (network/CORS blocked) — the R2 bucket CORS policy most likely does not allow this site's origin (${origin}).`
    );
  }
  const { code, message } = parseStorageXmlError(body);
  const detail = [code, message].filter(Boolean).join(": ");
  return (
    `স্টোরেজ আপলোড ব্যর্থ (HTTP ${status}${detail ? `, ${detail}` : ""}) — ` +
    `R2 token-এর Object Read & Write permission, bucket নাম ও endpoint যাচাই করুন। ` +
    `/ Storage upload failed (HTTP ${status}${detail ? `, ${detail}` : ""}).`
  );
}

/** PUT one prepared part at its presigned URL; resolves an outcome
 *  (never rejects) carrying the REAL failure reason (wave H1). */
function putWithProgress(
  prepared: PreparedImageUpload,
  ticket: UploadTicket,
  onLoaded: (loadedBytes: number) => void,
): Promise<StoragePutOutcome> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", ticket.uploadUrl);
    xhr.setRequestHeader("Content-Type", prepared.contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onLoaded(event.loaded);
    };
    xhr.onload = () =>
      resolve(
        xhr.status >= 200 && xhr.status < 300
          ? { ok: true }
          : { ok: false, error: describeStoragePutFailure(xhr.status, xhr.responseText ?? "") },
      );
    xhr.onerror = () => resolve({ ok: false, error: describeStoragePutFailure(0) });
    xhr.onabort = () => resolve({ ok: false, error: describeStoragePutFailure(0) });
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
  visibility: "public" | "private" = "public",
): Promise<MediaUploadFileResult> {
  const fail = (error: string): MediaUploadFileResult => ({ ok: false, filename: file.name, error });
  try {
    const isImage = IMAGE_TYPES.has(file.type);
    const isVideo = VIDEO_TYPES.has(file.type);
    const parts: PreparedPart[] = [];
    let width: number | null = null;
    let height: number | null = null;
    let durationSeconds: number | null = null;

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
      // Wave M6: when watermarking is enabled, the medium + large
      // renditions are stamped while they are generated (the config
      // fetch fails safe to disabled — it can never block or wrongly
      // mark an upload). The thumb and the original are NEVER marked.
      const watermarkConfig = await fetchMediaWatermarkConfig();
      for (const kind of MEDIA_VARIANT_KINDS) {
        const maxEdge = MEDIA_VARIANT_MAX_EDGE[kind];
        const decorate =
          kind === "thumb" ? undefined : await watermarkDecoratorFor(watermarkConfig);
        const rendition = await makeRendition(file, maxEdge, decorate ? { decorate } : undefined);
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
    } else if (isVideo) {
      // Wave M7: the video itself uploads untouched (no transcoding
      // exists — the stored bytes are the merchant's bytes). The
      // poster frame becomes the thumb + medium renditions through
      // the same ticket flow as image renditions, so library grids
      // and the PDP gallery show the frame, not a blank tile. If the
      // browser cannot decode the video, the upload still succeeds —
      // just without a poster or dimensions.
      parts.push({
        prepared: { body: file, name: file.name, contentType: file.type, sizeBytes: file.size },
        kind: "original",
        width: 0,
      });
      const capture = await captureVideoPoster(file);
      if (capture) {
        width = capture.width;
        height = capture.height;
        durationSeconds = capture.durationSeconds;
        const stem = file.name.replace(/\.[^.]+$/, "") || "video";
        for (const kind of ["thumb", "medium"] as const) {
          const maxEdge = MEDIA_VARIANT_MAX_EDGE[kind];
          const rendition = await makeRendition(capture.poster, maxEdge);
          if (!rendition) continue;
          const ext = rendition.contentType === "image/png" ? "png" : "webp";
          const renditionWidth = Math.max(
            1,
            Math.round(
              capture.width * Math.min(1, maxEdge / Math.max(capture.width, capture.height)),
            ),
          );
          parts.push({
            prepared: { ...rendition, name: `${stem}-${kind}.${ext}` },
            kind,
            width: renditionWidth,
          });
        }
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
        // Wave M9: private batches mint keys under `private/`.
        ...(visibility === "private" ? { visibility } : {}),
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
    const originalPut = putResults[0];
    if (!originalPut?.ok) {
      return fail(originalPut?.error ?? "Storage upload failed for the original file.");
    }

    const originalTicket = tickets[0] as UploadTicket;
    const variants: NonNullable<MediaLibraryAsset["variants"]> = {};
    parts.forEach((part, idx) => {
      if (part.kind === "original" || !putResults[idx]?.ok) return;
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
            durationSeconds,
            folder,
            ...(meta?.title !== undefined ? { title: meta.title } : {}),
            ...(meta?.altText !== undefined ? { altText: meta.altText } : {}),
            variants: Object.keys(variants).length > 0 ? variants : null,
            hash,
            // Wave M9: for a private asset the server validates the
            // bucket URL above as a minting proof, then stores the
            // app-route URL instead — the returned asset carries it.
            ...(visibility === "private" ? { visibility } : {}),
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
    /** Wave M9: upload as private media (private/ prefix; the
     *  confirmed asset's url is the authenticated app route). Used
     *  by the vendor-KYC upload; the library's upload toggle sets
     *  it too. Default "public". */
    visibility?: "public" | "private";
  } = {},
): Promise<MediaUploadFileResult[]> {
  const folder = options.folder ?? null;
  const visibility = options.visibility ?? "public";
  return Promise.all(
    files.map((file) => uploadOneFile(file, folder, options.onProgress, options.meta, visibility)),
  );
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
    // Wave M6: regenerated medium/large renditions go through the
    // same makeRendition call as fresh uploads, so the watermark
    // (when enabled) is stamped on them too — this is the one way
    // an existing asset's renditions pick the mark up.
    const watermarkConfig = await fetchMediaWatermarkConfig();
    for (const kind of missing) {
      const maxEdge = MEDIA_VARIANT_MAX_EDGE[kind];
      const decorate =
        kind === "thumb" ? undefined : await watermarkDecoratorFor(watermarkConfig);
      const rendition = await makeRendition(file, maxEdge, decorate ? { decorate } : undefined);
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
    const failedPut = putResults.find((r) => !r.ok);
    if (failedPut && !failedPut.ok) return fail(failedPut.error);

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
