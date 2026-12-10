/**
 * Media AI seams — alt-text suggestions + background removal
 * (wave M8). Both features sit behind ADMIN-CONFIGURED provider
 * keys (settings media.ai_* / media.bgremove_*); this module is a
 * SEAM, not a bundled integration:
 *
 * HONESTY CONTRACT (platform rule — never fake a result):
 *  - No provider configured → the resolvers below report
 *    configured: false, the media library does not render the
 *    actions at all, and the API answers 409 AI_NOT_CONFIGURED /
 *    BG_NOT_CONFIGURED. Nothing is generated locally to fill the
 *    gap: no template alt text, no locally "cut out" image.
 *  - A configured provider that fails, times out, or answers
 *    unusably surfaces as AI_PROVIDER_ERROR / AI_INVALID_RESPONSE
 *    (502) with the provider's own status — never a silent
 *    fallback.
 *  - Alt text is a SUGGESTION: this module returns { bn, en } and
 *    persists NOTHING. The drawer saves only when the admin clicks
 *    "use" on one of the two (the normal asset PATCH).
 *  - Background removal stores its result as a NEW MediaAsset
 *    through the same fail-closed confirm as imports (wave M5);
 *    the original asset and its storage objects are untouched.
 *  - PRIVATE assets (visibility "private" — prescriptions, KYC
 *    documents) are REFUSED here: their bytes are never sent to an
 *    external provider, and their row url is an authenticated app
 *    route, not a fetchable object URL.
 *
 * IMAGE FETCH TRUST CASE: the bytes are fetched from THIS store's
 * own storage. A public asset's url was validated fail-closed at
 * confirm time (confirmMediaAsset requires it to be exactly the
 * public URL this store's storage config derives for its key), so
 * fetching it is a first-party read — NOT the arbitrary-URL case
 * the M5 import SSRF guard (src/media/import-url.ts) exists for,
 * and that guard is deliberately not reused here. The fetch is
 * still bounded: one deadline, a byte cap, and an image/*
 * content-type requirement.
 *
 * PROVIDER CONTRACTS:
 *  - Alt text: OpenAI-compatible chat completions —
 *    POST {baseUrl}/chat/completions with
 *    Authorization: Bearer <key>, a vision message whose
 *    image_url part carries the image as a data URL, and
 *    response_format json_object; the model must answer
 *    {"bn": "...", "en": "..."}. Provider "openai" defaults the
 *    base URL to https://api.openai.com/v1; provider "custom"
 *    requires media.ai_base_url.
 *  - Background removal: POST media.bgremove_endpoint as
 *    multipart/form-data with the image in the form field
 *    "image_file" and the API key in the header named by
 *    media.bgremove_api_key_header (default "X-Api-Key" — the
 *    remove.bg / Photoroom convention). The endpoint must answer
 *    200 with the cut-out image bytes (PNG expected; any image/*
 *    content type is accepted and stored under its real type).
 */
import { createHash } from "node:crypto";
import { getSetting } from "@/lib/settings";
import {
  buildMediaKey,
  mediaPublicUrl,
  putStorageObject,
  resolveStorageConfig,
} from "@/catalog/media-server";
import { confirmMediaAsset, getMediaAssetRow, type MediaAssetRow } from "./service";

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type MediaAiErrorCode =
  | "AI_NOT_CONFIGURED"
  | "BG_NOT_CONFIGURED"
  | "ASSET_NOT_FOUND"
  | "NOT_AN_IMAGE"
  | "PRIVATE_ASSET"
  | "IMAGE_FETCH_FAILED"
  | "AI_PROVIDER_ERROR"
  | "AI_INVALID_RESPONSE"
  | "BG_PROVIDER_ERROR"
  | "BG_INVALID_RESPONSE"
  | "STORAGE_NOT_CONFIGURED"
  | "STORAGE_ERROR";

const STATUS_BY_CODE: Record<MediaAiErrorCode, number> = {
  AI_NOT_CONFIGURED: 409,
  BG_NOT_CONFIGURED: 409,
  ASSET_NOT_FOUND: 404,
  NOT_AN_IMAGE: 400,
  PRIVATE_ASSET: 400,
  STORAGE_NOT_CONFIGURED: 400,
  IMAGE_FETCH_FAILED: 502,
  AI_PROVIDER_ERROR: 502,
  AI_INVALID_RESPONSE: 502,
  BG_PROVIDER_ERROR: 502,
  BG_INVALID_RESPONSE: 502,
  STORAGE_ERROR: 502,
};

export class MediaAiError extends Error {
  readonly code: MediaAiErrorCode;
  /** HTTP status the routes answer for this code. */
  readonly status: number;
  constructor(code: MediaAiErrorCode, message: string) {
    super(message);
    this.name = "MediaAiError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
  }
}

/* ------------------------------------------------------------------ */
/* Config resolution (pure resolvers + settings loaders)               */
/* ------------------------------------------------------------------ */

export type MediaAiProviderChoice = "openai" | "custom";

export interface MediaAiConfig {
  configured: boolean;
  provider: MediaAiProviderChoice | null;
  /** Secret — server-side only, never returned to a client. */
  apiKey: string;
  model: string;
  baseUrl: string;
}

export const MEDIA_AI_DEFAULT_MODEL = "gpt-4o-mini";
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

export function resolveMediaAiConfig(input: {
  provider: string | null;
  apiKey: string | null;
  model: string | null;
  baseUrl: string | null;
}): MediaAiConfig {
  const choice = (input.provider ?? "").trim().toLowerCase();
  const provider: MediaAiProviderChoice | null =
    choice === "openai" ? "openai" : choice === "custom" ? "custom" : null;
  const apiKey = (input.apiKey ?? "").trim();
  const model = (input.model ?? "").trim() || MEDIA_AI_DEFAULT_MODEL;
  const givenBase = (input.baseUrl ?? "").trim().replace(/\/+$/, "");
  const baseUrl = provider === "openai" ? givenBase || OPENAI_BASE_URL : givenBase;
  return {
    configured: provider !== null && apiKey !== "" && baseUrl !== "",
    provider,
    apiKey,
    model,
    baseUrl,
  };
}

export interface MediaBgRemoveConfig {
  configured: boolean;
  endpoint: string;
  /** Secret — server-side only, never returned to a client. */
  apiKey: string;
  apiKeyHeader: string;
}

export const BG_DEFAULT_KEY_HEADER = "X-Api-Key";

/** HTTP header names are tokens; anything else falls back to the
 *  default rather than producing an unsendable request. */
function cleanHeaderName(raw: string | null): string {
  const value = (raw ?? "").trim();
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value) ? value : BG_DEFAULT_KEY_HEADER;
}

export function resolveBgRemoveConfig(input: {
  endpoint: string | null;
  apiKey: string | null;
  apiKeyHeader: string | null;
}): MediaBgRemoveConfig {
  const endpoint = (input.endpoint ?? "").trim();
  const apiKey = (input.apiKey ?? "").trim();
  let endpointOk = false;
  try {
    const url = new URL(endpoint);
    endpointOk = url.protocol === "http:" || url.protocol === "https:";
  } catch {
    endpointOk = false;
  }
  return {
    configured: endpointOk && apiKey !== "",
    endpoint,
    apiKey,
    apiKeyHeader: cleanHeaderName(input.apiKeyHeader),
  };
}

/** Settings-backed loaders. A settings read failure resolves to
 *  NOT configured — a hiccup must never invent a configuration. */
export async function loadMediaAiConfig(): Promise<MediaAiConfig> {
  try {
    const [provider, apiKey, model, baseUrl] = await Promise.all([
      getSetting("media.ai_provider"),
      getSetting("media.ai_api_key"),
      getSetting("media.ai_model"),
      getSetting("media.ai_base_url"),
    ]);
    return resolveMediaAiConfig({ provider, apiKey, model, baseUrl });
  } catch {
    return resolveMediaAiConfig({ provider: null, apiKey: null, model: null, baseUrl: null });
  }
}

export async function loadBgRemoveConfig(): Promise<MediaBgRemoveConfig> {
  try {
    const [endpoint, apiKey, apiKeyHeader] = await Promise.all([
      getSetting("media.bgremove_endpoint"),
      getSetting("media.bgremove_api_key"),
      getSetting("media.bgremove_api_key_header"),
    ]);
    return resolveBgRemoveConfig({ endpoint, apiKey, apiKeyHeader });
  } catch {
    return resolveBgRemoveConfig({ endpoint: null, apiKey: null, apiKeyHeader: null });
  }
}

/* ------------------------------------------------------------------ */
/* Shared asset guards + own-storage fetch                             */
/* ------------------------------------------------------------------ */

const MAX_SOURCE_BYTES = 25 * 1024 * 1024; // 25 MB, the M5 import cap
const SOURCE_FETCH_TIMEOUT_MS = 20_000;
const ALT_PROVIDER_TIMEOUT_MS = 45_000;
const BG_PROVIDER_TIMEOUT_MS = 60_000;

async function loadImageAsset(assetId: string): Promise<MediaAssetRow> {
  const asset = await getMediaAssetRow(assetId);
  if (asset === null || asset.deletedAt !== null) {
    throw new MediaAiError("ASSET_NOT_FOUND", "Media asset not found.");
  }
  if (!asset.mimeType.startsWith("image/")) {
    throw new MediaAiError("NOT_AN_IMAGE", "AI media tools only work on image assets.");
  }
  if (asset.visibility === "private") {
    throw new MediaAiError(
      "PRIVATE_ASSET",
      "Private assets are never sent to an external AI provider.",
    );
  }
  return asset;
}

/** One rendition's URL from the variants Json (defensively parsed,
 *  the same discipline as the service's variant handling). */
function variantUrl(asset: MediaAssetRow, kind: "thumb" | "medium" | "large"): string | null {
  const variants = asset.variants;
  if (typeof variants !== "object" || variants === null) return null;
  const entry = (variants as Record<string, unknown>)[kind];
  if (typeof entry !== "object" || entry === null) return null;
  const url = (entry as { url?: unknown }).url;
  return typeof url === "string" && url !== "" ? url : null;
}

async function readBodyWithCap(res: Response, cap: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) {
    throw new Error(`body larger than the ${cap}-byte cap`);
  }
  const buffer = new Uint8Array(await res.arrayBuffer());
  if (buffer.byteLength > cap) throw new Error(`body larger than the ${cap}-byte cap`);
  return buffer;
}

/** Fetch image bytes from THIS store's own storage (see the trust
 *  note in the file header). Bounded + image-only. */
async function fetchOwnImage(
  url: string,
  fallbackMime: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SOURCE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new MediaAiError(
        "IMAGE_FETCH_FAILED",
        `The asset's image could not be read from storage (HTTP ${res.status}).`,
      );
    }
    const contentType =
      (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() || fallbackMime;
    if (!contentType.startsWith("image/")) {
      throw new MediaAiError(
        "IMAGE_FETCH_FAILED",
        `Storage returned a non-image response (${contentType || "unknown content type"}).`,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = await readBodyWithCap(res, MAX_SOURCE_BYTES);
    } catch {
      throw new MediaAiError(
        "IMAGE_FETCH_FAILED",
        `The asset's image is larger than the ${MAX_SOURCE_BYTES / (1024 * 1024)} MB AI limit.`,
      );
    }
    if (bytes.byteLength === 0) {
      throw new MediaAiError("IMAGE_FETCH_FAILED", "Storage returned an empty file.");
    }
    return { bytes, contentType };
  } catch (error) {
    if (error instanceof MediaAiError) throw error;
    throw new MediaAiError(
      "IMAGE_FETCH_FAILED",
      controller.signal.aborted
        ? "Reading the asset's image from storage timed out."
        : "The asset's image could not be read from storage.",
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Provider error bodies are surfaced (status + a short excerpt) so
 *  a misconfigured key/endpoint is diagnosable; the excerpt is the
 *  PROVIDER's own text — our key is a request header and is never
 *  part of it. */
async function providerErrorExcerpt(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed === "" ? "" : `: ${trimmed.slice(0, 300)}`;
}

/* ------------------------------------------------------------------ */
/* Alt-text suggestion                                                 */
/* ------------------------------------------------------------------ */

export interface AltTextSuggestion {
  bn: string;
  en: string;
  provider: MediaAiProviderChoice;
  model: string;
}

const ALT_TEXT_MAX_CHARS = 300;

function clampAlt(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > ALT_TEXT_MAX_CHARS ? trimmed.slice(0, ALT_TEXT_MAX_CHARS).trim() : trimmed;
}

const ALT_SYSTEM_PROMPT = [
  "You write alt text for e-commerce product photos in an online shop in Bangladesh.",
  "Describe ONLY what is visible in the image — the product, its colour, material or shape when clearly visible. Never invent brand names, prices, offers, or details you cannot see.",
  'Return ONLY a JSON object with keys "bn" (the alt text in natural Bangla / বাংলা) and "en" (the same alt text in natural English).',
  "Each value: one short phrase or sentence, at most 125 characters, plain text — no quotes, no markdown, no trailing period needed.",
].join(" ");

/**
 * Ask the configured vision provider for Bangla + English alt text
 * for one asset. Persists NOTHING — the admin applies a suggestion
 * explicitly in the drawer. Throws MediaAiError on every failure
 * path; never returns locally-invented text.
 */
export async function suggestMediaAltText(assetId: string): Promise<AltTextSuggestion> {
  const asset = await loadImageAsset(assetId);
  const config = await loadMediaAiConfig();
  if (!config.configured || config.provider === null) {
    throw new MediaAiError(
      "AI_NOT_CONFIGURED",
      "AI provider is not configured. Set the media AI provider and API key in Admin > Media Library (AI tools settings), then try again. Nothing was generated.",
    );
  }
  // The medium rendition (≤800px) is what vision models consume
  // anyway — sending it instead of a multi-MB original is cheaper
  // and faster, and it is the same picture. Fall back to the
  // original when no rendition exists.
  const sourceUrl = variantUrl(asset, "medium") ?? asset.url;
  const image = await fetchOwnImage(sourceUrl, asset.mimeType);
  const dataUrl = `data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALT_PROVIDER_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.4,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: ALT_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: `Write the alt text for this product image. Filename, for context only: ${asset.filename}` },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
  } catch {
    throw new MediaAiError(
      "AI_PROVIDER_ERROR",
      controller.signal.aborted
        ? "The AI provider call timed out. Nothing was generated — please try again."
        : "The AI provider could not be reached. Nothing was generated — please try again.",
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new MediaAiError(
      "AI_PROVIDER_ERROR",
      `The AI provider answered HTTP ${res.status}${await providerErrorExcerpt(res)}. Nothing was generated.`,
    );
  }
  const data = (await res.json().catch(() => null)) as {
    choices?: Array<{ message?: { content?: string } }>;
  } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new MediaAiError(
      "AI_INVALID_RESPONSE",
      "The AI provider returned an unusable response. Nothing was generated — please try again.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new MediaAiError(
      "AI_INVALID_RESPONSE",
      "The AI provider returned an unusable response. Nothing was generated — please try again.",
    );
  }
  const record = parsed as { bn?: unknown; en?: unknown } | null;
  const bn = typeof record?.bn === "string" ? clampAlt(record.bn) : "";
  const en = typeof record?.en === "string" ? clampAlt(record.en) : "";
  if (bn === "" || en === "") {
    throw new MediaAiError(
      "AI_INVALID_RESPONSE",
      "The AI provider response was missing the Bangla or English alt text. Nothing was generated — please try again.",
    );
  }
  return { bn, en, provider: config.provider, model: config.model };
}

/* ------------------------------------------------------------------ */
/* Background removal                                                  */
/* ------------------------------------------------------------------ */

const EXTENSION_BY_IMAGE_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/webp": ".webp",
  "image/jpeg": ".jpg",
};

function resultFilename(sourceFilename: string, contentType: string): string {
  const stem = sourceFilename.replace(/\.[a-z0-9]{1,10}$/i, "").trim() || "image";
  return `${stem}-no-bg${EXTENSION_BY_IMAGE_MIME[contentType] ?? ".png"}`;
}

export interface BgRemoveResult {
  asset: MediaAssetRow;
  sourceAssetId: string;
  /** Host of the configured endpoint, for the audit trail — the
   *  full URL (and never the key) stays out of logs. */
  endpointHost: string | null;
}

/**
 * Send one asset's ORIGINAL bytes to the configured background-
 * removal provider and store the returned cut-out as a NEW
 * MediaAsset (server-side PUT + the fail-closed confirm, exactly
 * like the M5 import). The original asset is untouched. Throws
 * MediaAiError on every failure path.
 */
export async function removeMediaBackground(
  assetId: string,
  uploadedById: string | null,
): Promise<BgRemoveResult> {
  const asset = await loadImageAsset(assetId);
  const config = await loadBgRemoveConfig();
  if (!config.configured) {
    throw new MediaAiError(
      "BG_NOT_CONFIGURED",
      "Background removal is not configured. Set the provider endpoint and API key in Admin > Media Library (AI tools settings), then try again. Nothing was generated.",
    );
  }
  const storage = await resolveStorageConfig();
  if (storage === null) {
    throw new MediaAiError(
      "STORAGE_NOT_CONFIGURED",
      "Storage is not configured; the result cannot be stored. Set up R2/S3 storage in Admin > Settings first.",
    );
  }
  const source = await fetchOwnImage(asset.url, asset.mimeType);

  const form = new FormData();
  form.append(
    "image_file",
    new Blob([new Uint8Array(source.bytes)], { type: source.contentType }),
    asset.filename,
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BG_PROVIDER_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(config.endpoint, {
      method: "POST",
      headers: {
        [config.apiKeyHeader]: config.apiKey,
        Accept: "image/png, image/*",
      },
      body: form,
      signal: controller.signal,
    });
  } catch {
    throw new MediaAiError(
      "BG_PROVIDER_ERROR",
      controller.signal.aborted
        ? "The background-removal provider call timed out. Nothing was generated — please try again."
        : "The background-removal provider could not be reached. Nothing was generated — please try again.",
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new MediaAiError(
      "BG_PROVIDER_ERROR",
      `The background-removal provider answered HTTP ${res.status}${await providerErrorExcerpt(res)}. Nothing was generated.`,
    );
  }
  const contentType =
    (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!contentType.startsWith("image/")) {
    throw new MediaAiError(
      "BG_INVALID_RESPONSE",
      `The background-removal provider did not return an image (content type: ${contentType || "unknown"}). Nothing was stored.`,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBodyWithCap(res, MAX_SOURCE_BYTES);
  } catch {
    throw new MediaAiError(
      "BG_INVALID_RESPONSE",
      `The background-removal result is larger than the ${MAX_SOURCE_BYTES / (1024 * 1024)} MB limit. Nothing was stored.`,
    );
  }
  if (bytes.byteLength === 0) {
    throw new MediaAiError(
      "BG_INVALID_RESPONSE",
      "The background-removal provider returned an empty file. Nothing was stored.",
    );
  }

  const filename = resultFilename(asset.filename, contentType);
  const key = buildMediaKey(asset.folder, filename);
  const put = await putStorageObject(storage, key, contentType, bytes);
  if (!put.ok) {
    throw new MediaAiError("STORAGE_ERROR", `The result could not be stored: ${put.message}`);
  }
  // The server holds the bytes, so this hash is computed — and
  // therefore trustworthy, unlike client-supplied upload hashes.
  const hash = createHash("sha256").update(bytes).digest("hex");
  const created = await confirmMediaAsset({
    storageKey: key,
    url: mediaPublicUrl(storage, key),
    filename,
    mimeType: contentType,
    sizeBytes: bytes.byteLength,
    width: null,
    height: null,
    folder: asset.folder,
    variants: null,
    hash,
    uploadedById,
    altText: asset.altText,
    title: asset.title,
  });
  let endpointHost: string | null = null;
  try {
    endpointHost = new URL(config.endpoint).hostname;
  } catch {
    endpointHost = null;
  }
  return { asset: created, sourceAssetId: asset.id, endpointHost };
}
