/**
 * Media uploads — SERVER side (P1, doc 16). The pure contract lives in
 * src/catalog/media.ts; THIS module is server-only (Settings store +
 * node:crypto) and implements the real direct-upload pipeline:
 *
 *  - Storage config resolves the house way (src/lib/settings.ts):
 *    Admin Settings row (secrets AES-256-GCM encrypted) -> env
 *    fallback -> built-in default. Provider is `storage.provider`
 *    ("r2" | "s3"); the provider's fields ride the provider-scoped
 *    settings pattern storage.<provider>.<field>:
 *      endpoint, region, bucket, access_key_id (secret),
 *      secret_access_key (secret), public_url
 *    plus the shared keys `storage.bucket` and `storage.cdn_url`
 *    (public base URL; env NEXT_PUBLIC_CDN_URL). Flat env fallbacks:
 *    STORAGE_PROVIDER / STORAGE_ENDPOINT / STORAGE_REGION /
 *    STORAGE_BUCKET / STORAGE_ACCESS_KEY_ID /
 *    STORAGE_SECRET_ACCESS_KEY / STORAGE_PUBLIC_URL.
 *  - Presigning is hand-rolled AWS Signature V4 (query-string auth)
 *    with node:crypto only — no @aws-sdk dependency, same approach as
 *    the web-push sender hand-rolling RFC 8291/8292. The signed
 *    headers are host + content-type + content-length, so storage
 *    rejects a PUT whose type or size differs from what the server
 *    validated (the 5 MB cap is enforced by storage, not by trust).
 *  - When storage is not fully configured, createProductImageUploads
 *    returns STORAGE_NOT_CONFIGURED and signs NOTHING — an upload is
 *    never reported as possible when it is not. Credentials are used
 *    to sign and are never returned, logged, or sent to the client;
 *    the client receives only the presigned URL + the public URL.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  getIntegrationConfigWithSecrets,
  getSetting,
} from "@/lib/settings";
import {
  MAX_DIGITAL_FILE_BYTES,
  MAX_DIGITAL_UPLOADS_PER_REQUEST,
  MAX_UPLOADS_PER_REQUEST,
  MAX_UPLOAD_BYTES,
  UPLOAD_EXPIRES_SECONDS,
  buildR2Key,
  buildReviewImageKey,
  isAllowedDigitalMime,
  isAllowedImageMime,
  maxMediaBytesForMime,
  MEDIA_FILE_MIME_TYPES,
  MEDIA_VIDEO_MIME_TYPES,
  type DigitalUploadTicket,
  type PresignedUploadTicket,
} from "./media";
import { MAX_REVIEW_PHOTOS } from "@/reviews/policy";

/* ------------------------------------------------------------------ */
/* Storage configuration                                               */
/* ------------------------------------------------------------------ */

export interface StorageConfig {
  provider: "r2" | "s3";
  /** S3 API endpoint origin (+ optional path prefix), no trailing slash. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public base URL objects are served from (CDN / R2 public / bucket URL), no trailing slash. */
  publicBaseUrl: string;
}

function clean(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

export type StorageConfigReason =
  | "ok"
  | "not_configured"
  | "secret_decrypt_failed"
  | "invalid_endpoint";

export interface StorageConfigResolution {
  config: StorageConfig | null;
  reason: StorageConfigReason;
  provider: "r2" | "s3";
  /** Field names still missing (never values). */
  missing: string[];
  /** True when no Public CDN URL is set and publicBaseUrl fell back
   *  to <endpoint>/<bucket> — R2 does not serve that publicly, so
   *  uploaded images will show broken (wave H1 warning). */
  publicUrlIsFallback: boolean;
  /** Non-fatal format warnings (endpoint looks wrong but resolves). */
  warnings: string[];
}

function isDecryptFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /SETTINGS_ENCRYPTION_KEY|decrypt|Unsupported encrypted|auth tag|bad decrypt|unable to authenticate/i.test(
    message,
  );
}

/**
 * Resolve the effective storage config WITH the failure reason
 * (wave H1): a saved secret that no longer decrypts (encryption key
 * missing/changed) used to look exactly like "not configured" even
 * though every field appeared filled. Never throws on a missing DB.
 */
export async function resolveStorageConfigDetailed(): Promise<StorageConfigResolution> {
  const providerRaw = clean(await getSetting("storage.provider").catch(() => null));
  const provider: "r2" | "s3" = providerRaw === "s3" ? "s3" : "r2";

  let scoped: Record<string, string> = {};
  let decryptFailed = false;
  try {
    scoped = await getIntegrationConfigWithSecrets("storage", provider);
  } catch (error) {
    scoped = {};
    if (isDecryptFailure(error)) {
      decryptFailed = true;
      // Distinct log line (no secret material): this is an operator
      // key problem, not a merchant "fields empty" problem.
      console.error(
        "[storage] saved storage secret could not be decrypted — check SETTINGS_ENCRYPTION_KEY (missing or changed since the secret was saved); re-save the R2 access keys after fixing it.",
      );
    }
  }
  const fromSettings = (field: string): string => clean(scoped[field]);

  const region =
    fromSettings("region") ||
    clean(process.env.STORAGE_REGION) ||
    (provider === "r2" ? "auto" : "us-east-1");
  const bucket =
    fromSettings("bucket") ||
    clean(await getSetting("storage.bucket").catch(() => null)) ||
    clean(process.env.STORAGE_BUCKET);
  const endpoint = stripTrailingSlashes(
    fromSettings("endpoint") ||
      clean(process.env.STORAGE_ENDPOINT) ||
      (provider === "s3" ? `https://s3.${region}.amazonaws.com` : ""),
  );
  const accessKeyId =
    fromSettings("access_key_id") || fromSettings("access_key") || clean(process.env.STORAGE_ACCESS_KEY_ID);
  const secretAccessKey =
    fromSettings("secret_access_key") ||
    fromSettings("secret_key") ||
    clean(process.env.STORAGE_SECRET_ACCESS_KEY);
  const configuredPublicUrl = stripTrailingSlashes(
    clean(await getSetting("storage.cdn_url").catch(() => null)) ||
      fromSettings("public_url") ||
      clean(process.env.STORAGE_PUBLIC_URL),
  );
  // Wave H1: an invalid Public CDN URL must not null the whole
  // config (uploads would die over a display-URL typo) — fall back
  // to <endpoint>/<bucket> and warn instead.
  let invalidPublicUrl = false;
  if (configuredPublicUrl !== "") {
    try {
      const parsed = new URL(configuredPublicUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") invalidPublicUrl = true;
    } catch {
      invalidPublicUrl = true;
    }
  }
  const publicUrlIsFallback =
    (configuredPublicUrl === "" || invalidPublicUrl) && endpoint !== "" && bucket !== "";
  const publicBaseUrl = invalidPublicUrl
    ? publicUrlIsFallback
      ? `${endpoint}/${bucket}`
      : ""
    : configuredPublicUrl || (publicUrlIsFallback ? `${endpoint}/${bucket}` : "");

  const missing: string[] = [];
  if (endpoint === "") missing.push("endpoint");
  if (bucket === "") missing.push("bucket");
  if (accessKeyId === "") missing.push("access_key_id");
  if (secretAccessKey === "") missing.push("secret_access_key");
  if (publicBaseUrl === "") missing.push("public_url");

  const warnings: string[] = [];
  if (provider === "r2" && endpoint !== "") {
    try {
      const host = new URL(endpoint).hostname;
      if (host.endsWith(".r2.dev")) {
        warnings.push(
          "endpoint_is_public_r2_dev: R2 Endpoint URL-এ pub-….r2.dev public link বসানো হয়েছে — ওটা Public CDN URL-এর জায়গা; endpoint হবে https://<account_id>.r2.cloudflarestorage.com",
        );
      } else if (bucket !== "" && host.startsWith(`${bucket}.`)) {
        warnings.push(
          "endpoint_contains_bucket: R2 Endpoint URL-এ bucket-এর নামসহ host বসানো হয়েছে — endpoint হবে শুধু https://<account_id>.r2.cloudflarestorage.com (bucket আলাদা field-এ)",
        );
      }
    } catch {
      /* invalid endpoint handled below */
    }
  }
  if (invalidPublicUrl) {
    warnings.push(
      "public_url_invalid: Public CDN URL-এর format ভুল — সেটা বাদ দিয়ে endpoint/bucket fallback ব্যবহার হচ্ছে, ছবি ভাঙা দেখাতে পারে। https:// সহ সঠিক r2.dev/custom domain URL বসান।",
    );
  } else if (publicUrlIsFallback) {
    warnings.push(
      "public_url_fallback: Public CDN URL খালি — ছবির public link endpoint/bucket দিয়ে তৈরি হবে, R2 সেটা public serve করে না, ছবি ভাঙা দেখাবে। r2.dev public URL বা custom domain বসান।",
    );
  }

  if (missing.length > 0) {
    return {
      config: null,
      reason: decryptFailed ? "secret_decrypt_failed" : "not_configured",
      provider,
      missing,
      publicUrlIsFallback,
      warnings,
    };
  }
  try {
    new URL(endpoint);
  } catch {
    return {
      config: null,
      reason: "invalid_endpoint",
      provider,
      missing,
      publicUrlIsFallback,
      warnings,
    };
  }
  return {
    config: { provider, endpoint, region, bucket, accessKeyId, secretAccessKey, publicBaseUrl },
    reason: "ok",
    provider,
    missing,
    publicUrlIsFallback,
    warnings,
  };
}

/** Bilingual operator message for a failed resolution (wave H1). */
export function storageConfigFailureMessage(resolution: StorageConfigResolution): string {
  if (resolution.reason === "secret_decrypt_failed") {
    return "স্টোরেজের সেভ করা secret key পড়া যাচ্ছে না (decrypt ব্যর্থ) — সার্ভারের SETTINGS_ENCRYPTION_KEY নেই বা বদলে গেছে। Key ঠিক করে Admin > Settings > Integrations-এ R2 access key আবার সেভ করুন। / Saved storage secret cannot be decrypted — check SETTINGS_ENCRYPTION_KEY and re-save the R2 keys.";
  }
  if (resolution.reason === "invalid_endpoint") {
    return "স্টোরেজ endpoint-এর format ভুল — R2 endpoint হবে https://<account_id>.r2.cloudflarestorage.com (https:// সহ, bucket ছাড়া)। / Storage endpoint format is invalid.";
  }
  const missing = resolution.missing.length > 0 ? ` (missing: ${resolution.missing.join(", ")})` : "";
  return `স্টোরেজ কনফিগার করা হয়নি${missing} — Admin > Settings > Integrations-এ R2 endpoint, bucket ও access key সেট করুন, তারপর আবার চেষ্টা করুন।`;
}

/**
 * Resolve the effective storage config, or null when any required
 * piece is missing. Never throws on a missing DB.
 */
export async function resolveStorageConfig(): Promise<StorageConfig | null> {
  return (await resolveStorageConfigDetailed()).config;
}

export async function isStorageConfigured(): Promise<boolean> {
  return (await resolveStorageConfig()) !== null;
}

/* ------------------------------------------------------------------ */
/* AWS Signature V4 presigning (query-string auth, PUT object)         */
/* ------------------------------------------------------------------ */

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

/** URI-encode each path segment; the "/" separators stay literal. */
function encodeKeyPath(key: string): string {
  return key.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}

function deriveSigningKey(secretAccessKey: string, dateStamp: string, region: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, "s3");
  return hmacSha256(kService, "aws4_request");
}

/**
 * Presign a PUT for one object. Virtual-hosted style
 * (https://<bucket>.<endpoint-host>/<key>) — the style both R2 and
 * AWS S3 prefer; an endpoint path prefix (rare, e.g. a MinIO mount)
 * is preserved in front of the key.
 */
export function presignPutObject(input: {
  config: StorageConfig;
  key: string;
  contentType: string;
  sizeBytes: number;
  expiresInSeconds?: number;
}): string {
  const { config, key, contentType, sizeBytes } = input;
  const expires = input.expiresInSeconds ?? UPLOAD_EXPIRES_SECONDS;

  const endpointUrl = new URL(config.endpoint);
  const host = `${config.bucket}.${endpointUrl.host}`;
  const basePath = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${basePath}/${encodeKeyPath(key)}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const signedHeaders = "content-length;content-type;host";

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k] as string)}`)
    .join("&");

  const canonicalHeaders =
    `content-length:${sizeBytes}\n` + `content-type:${contentType}\n` + `host:${host}\n`;
  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", deriveSigningKey(config.secretAccessKey, dateStamp, config.region))
    .update(stringToSign, "utf8")
    .digest("hex");

  const scheme = endpointUrl.protocol.replace(/:$/, "");
  return `${scheme}://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/* ------------------------------------------------------------------ */
/* Delete + list (media wave M3) — presigned DELETE / ListObjectsV2    */
/*                                                                     */
/* The media library's permanent delete and orphan sweep need the    */
/* two operations the PUT/GET signers never covered. Both follow     */
/* the presignGetObject shape (host-only signed headers — neither     */
/* request carries content headers to bind). The executors below     */
/* perform the request server-side with the presigned URL; callers   */
/* get honest per-call results, never a blanket success.              */
/* ------------------------------------------------------------------ */

/** Presign a DELETE for one object (media wave M3). */
export function presignDeleteObject(input: {
  config: StorageConfig;
  key: string;
  expiresInSeconds?: number;
}): string {
  const { config, key } = input;
  const expires = input.expiresInSeconds ?? UPLOAD_EXPIRES_SECONDS;

  const endpointUrl = new URL(config.endpoint);
  const host = `${config.bucket}.${endpointUrl.host}`;
  const basePath = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${basePath}/${encodeKeyPath(key)}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const signedHeaders = "host";

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k] as string)}`)
    .join("&");

  const canonicalRequest = [
    "DELETE",
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", deriveSigningKey(config.secretAccessKey, dateStamp, config.region))
    .update(stringToSign, "utf8")
    .digest("hex");

  const scheme = endpointUrl.protocol.replace(/:$/, "");
  return `${scheme}://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Presign a ListObjectsV2 GET on the bucket (media wave M3). The
 * canonical URI is the bucket ROOT (virtual-hosted host + endpoint
 * path prefix); the list parameters (list-type, prefix, max-keys,
 * continuation-token) are part of the signed canonical query, sorted
 * together with the X-Amz-* parameters exactly as S3 requires.
 */
export function presignListObjects(input: {
  config: StorageConfig;
  prefix?: string;
  continuationToken?: string;
  maxKeys?: number;
  expiresInSeconds?: number;
}): string {
  const { config } = input;
  const expires = input.expiresInSeconds ?? UPLOAD_EXPIRES_SECONDS;

  const endpointUrl = new URL(config.endpoint);
  const host = `${config.bucket}.${endpointUrl.host}`;
  const basePath = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${basePath}/`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const signedHeaders = "host";

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedHeaders,
    "list-type": "2",
    "max-keys": String(input.maxKeys ?? 1000),
  };
  if (input.prefix) queryParams["prefix"] = input.prefix;
  if (input.continuationToken) queryParams["continuation-token"] = input.continuationToken;
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k] as string)}`)
    .join("&");

  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", deriveSigningKey(config.secretAccessKey, dateStamp, config.region))
    .update(stringToSign, "utf8")
    .digest("hex");

  const scheme = endpointUrl.protocol.replace(/:$/, "");
  return `${scheme}://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export type StorageDeleteResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

/** Extract the <Message> from an S3 error body, for honest reports. */
function s3ErrorMessage(body: string, fallback: string): string {
  const match = /<Message>([\s\S]*?)<\/Message>/.exec(body);
  const message = match?.[1]?.trim();
  return message ? message.slice(0, 300) : fallback;
}

/**
 * Delete one object via its presigned DELETE URL. S3 DeleteObject
 * is idempotent (204 whether or not the key existed); a 404 from an
 * S3-compatible store means the same goal state — the object is
 * gone — so both count as success. Anything else is reported with
 * the store's own error message; the caller decides what an
 * incomplete deletion means (the media service keeps the DB row).
 */
export async function deleteStorageObject(
  config: StorageConfig,
  key: string,
): Promise<StorageDeleteResult> {
  const url = presignDeleteObject({ config, key });
  let res: Response;
  try {
    res = await fetch(url, { method: "DELETE" });
  } catch {
    return { ok: false, status: 0, message: "Storage request failed (network error)." };
  }
  if (res.status === 200 || res.status === 204 || res.status === 404) {
    return { ok: true };
  }
  const body = await res.text().catch(() => "");
  return {
    ok: false,
    status: res.status,
    message: s3ErrorMessage(body, `Storage delete failed (HTTP ${res.status}).`),
  };
}

export type StoragePutResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

/**
 * Upload bytes to storage SERVER-side (media wave M5 — import from
 * URL): the bytes already live on this server (fetched from an
 * external URL), so instead of handing the presigned URL to a
 * browser we PUT through it ourselves, exactly like
 * deleteStorageObject / listStorageObjects execute their presigned
 * URLs. presignPutObject binds content-type + content-length as
 * signed headers, so the request sends precisely those values;
 * storage rejects anything else. Any non-2xx is reported with the
 * store's own error message — the caller never registers an asset
 * whose object did not actually land.
 */
export async function putStorageObject(
  config: StorageConfig,
  key: string,
  contentType: string,
  body: Uint8Array,
): Promise<StoragePutResult> {
  const url = presignPutObject({ config, key, contentType, sizeBytes: body.byteLength });
  let res: Response;
  try {
    res = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(body.byteLength),
      },
      body: new Uint8Array(body),
    });
  } catch {
    return { ok: false, status: 0, message: "Storage request failed (network error)." };
  }
  if (res.status >= 200 && res.status < 300) return { ok: true };
  const text = await res.text().catch(() => "");
  return {
    ok: false,
    status: res.status,
    message: s3ErrorMessage(text, `Storage upload failed (HTTP ${res.status}).`),
  };
}

export interface StorageObjectEntry {
  key: string;
  sizeBytes: number;
}

export type StorageListResult =
  | { ok: true; objects: StorageObjectEntry[] }
  | { ok: false; status: number; message: string };

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

/** Parse one ListObjectsV2 page (the response shape is small and
 *  regular; keys this system mints are slug-safe, but entities are
 *  still decoded so foreign keys report truthfully). */
function parseListObjectsPage(xml: string): {
  objects: StorageObjectEntry[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
} {
  const objects: StorageObjectEntry[] = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let block: RegExpExecArray | null;
  while ((block = contentsRe.exec(xml)) !== null) {
    const inner = block[1] as string;
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(inner)?.[1];
    const size = /<Size>(\d+)<\/Size>/.exec(inner)?.[1];
    if (key !== undefined) {
      objects.push({ key: xmlUnescape(key), sizeBytes: size ? Number(size) : 0 });
    }
  }
  const isTruncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1];
  return {
    objects,
    isTruncated,
    nextContinuationToken: token ? xmlUnescape(token) : null,
  };
}

/**
 * List EVERY object under `prefix`, following continuation tokens
 * (1000 keys per page, capped at 200 pages so a pathological bucket
 * cannot loop forever — hitting the cap is reported as an error,
 * not a silent partial list).
 */
export async function listStorageObjects(
  config: StorageConfig,
  prefix: string,
): Promise<StorageListResult> {
  const objects: StorageObjectEntry[] = [];
  let continuationToken: string | undefined;
  const MAX_PAGES = 200;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = presignListObjects({ config, prefix, continuationToken, maxKeys: 1000 });
    let res: Response;
    try {
      res = await fetch(url);
    } catch {
      return { ok: false, status: 0, message: "Storage request failed (network error)." };
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        message: s3ErrorMessage(body, `Storage list failed (HTTP ${res.status}).`),
      };
    }
    const parsed = parseListObjectsPage(await res.text());
    objects.push(...parsed.objects);
    if (!parsed.isTruncated) return { ok: true, objects };
    if (!parsed.nextContinuationToken) {
      return { ok: false, status: 0, message: "Storage list was truncated without a continuation token." };
    }
    continuationToken = parsed.nextContinuationToken;
  }
  return { ok: false, status: 0, message: "Storage list exceeded the page cap (200,000 objects)." };
}

/* ------------------------------------------------------------------ */
/* Upload tickets for the admin endpoint                               */
/* ------------------------------------------------------------------ */

export interface UploadFileRequest {
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export type CreateUploadsResult =
  | { ok: true; uploads: PresignedUploadTicket[] }
  | { ok: false; code: "STORAGE_NOT_CONFIGURED"; message: string }
  | { ok: false; code: "INVALID_FILE"; message: string };

function sanitizeSlug(value: string | null | undefined): string {
  const slug = (value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "product";
}

/**
 * Validate the batch and mint one presigned PUT ticket per file.
 * File bytes never pass through this server: the client PUTs each
 * file straight to storage at `uploadUrl`, then stores `publicUrl`
 * on the product. Validation errors reject the WHOLE batch (no
 * half-issued ticket sets to reconcile in the editor).
 */
export async function createProductImageUploads(input: {
  productSlug?: string | null;
  files: UploadFileRequest[];
}): Promise<CreateUploadsResult> {
  if (input.files.length === 0) {
    return { ok: false, code: "INVALID_FILE", message: "কোনো ফাইল পাঠানো হয়নি।" };
  }
  if (input.files.length > MAX_UPLOADS_PER_REQUEST) {
    return {
      ok: false,
      code: "INVALID_FILE",
      message: `একবারে সর্বোচ্চ ${MAX_UPLOADS_PER_REQUEST}টি ছবি আপলোড করা যাবে।`,
    };
  }
  for (const file of input.files) {
    if (!isAllowedImageMime(file.contentType)) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `অসমর্থিত ছবির ধরন: ${file.filename} (${file.contentType || "unknown"}) — JPEG, PNG, WebP বা AVIF ব্যবহার করুন।`,
      };
    }
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes <= 0 || file.sizeBytes > MAX_UPLOAD_BYTES) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `${file.filename}: ছবির আকার 0-এর বেশি এবং সর্বোচ্চ ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB হতে হবে।`,
      };
    }
    if (typeof file.filename !== "string" || file.filename.trim() === "") {
      return { ok: false, code: "INVALID_FILE", message: "ফাইলের নাম আবশ্যক।" };
    }
  }

  const resolution = await resolveStorageConfigDetailed();
  const config = resolution.config;
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message: `${storageConfigFailureMessage(resolution)} ততক্ষণ ছবির URL বসিয়ে কাজ চালানো যাবে।`,
    };
  }

  const slug = sanitizeSlug(input.productSlug);
  const uploads: PresignedUploadTicket[] = input.files.map((file) => {
    // Random infix: two same-named files in one batch (or one
    // millisecond) must never mint the same object key.
    const key = buildR2Key(slug, `${randomBytes(4).toString("hex")}-${file.filename}`);
    return {
      filename: file.filename,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      key,
      uploadUrl: presignPutObject({ config, key, contentType: file.contentType, sizeBytes: file.sizeBytes }),
      publicUrl: `${config.publicBaseUrl}/${encodeKeyPath(key)}`,
      expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
    };
  });
  return { ok: true, uploads };
}

/* ------------------------------------------------------------------ */
/* Review photos (Wave D) — presigned PUT tickets + URL ownership      */
/* ------------------------------------------------------------------ */

/**
 * Validate a review-photo batch and mint one presigned PUT ticket per
 * file — the review sibling of createProductImageUploads, sharing its
 * validation contract (image types, 5 MB signed cap, whole-batch
 * rejection) and its signing path. Keys land under `reviews/<slug>/`
 * (buildReviewImageKey); the create-review endpoint accepts only
 * public URLs under that prefix (isStoreReviewImageUrl below), so a
 * review can never point at a product image or an external URL.
 * Batch size is capped at MAX_REVIEW_PHOTOS, not the product cap.
 */
export async function createReviewImageUploads(input: {
  productSlug?: string | null;
  files: UploadFileRequest[];
}): Promise<CreateUploadsResult> {
  if (input.files.length === 0) {
    return { ok: false, code: "INVALID_FILE", message: "কোনো ফাইল পাঠানো হয়নি।" };
  }
  if (input.files.length > MAX_REVIEW_PHOTOS) {
    return {
      ok: false,
      code: "INVALID_FILE",
      message: `একটি রিভিউতে সর্বোচ্চ ${MAX_REVIEW_PHOTOS}টি ছবি যোগ করা যাবে।`,
    };
  }
  for (const file of input.files) {
    if (!isAllowedImageMime(file.contentType)) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `অসমর্থিত ছবির ধরন: ${file.filename} (${file.contentType || "unknown"}) — JPEG, PNG, WebP বা AVIF ব্যবহার করুন।`,
      };
    }
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes <= 0 || file.sizeBytes > MAX_UPLOAD_BYTES) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `${file.filename}: ছবির আকার 0-এর বেশি এবং সর্বোচ্চ ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB হতে হবে।`,
      };
    }
    if (typeof file.filename !== "string" || file.filename.trim() === "") {
      return { ok: false, code: "INVALID_FILE", message: "ফাইলের নাম আবশ্যক।" };
    }
  }

  const resolution = await resolveStorageConfigDetailed();
  const config = resolution.config;
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message: storageConfigFailureMessage(resolution),
    };
  }

  const slug = sanitizeSlug(input.productSlug);
  const uploads: PresignedUploadTicket[] = input.files.map((file) => {
    const key = buildReviewImageKey(slug, `${randomBytes(4).toString("hex")}-${file.filename}`);
    return {
      filename: file.filename,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      key,
      uploadUrl: presignPutObject({ config, key, contentType: file.contentType, sizeBytes: file.sizeBytes }),
      publicUrl: `${config.publicBaseUrl}/${encodeKeyPath(key)}`,
      expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
    };
  });
  return { ok: true, uploads };
}

/**
 * True when `url` is a public URL of THIS store's storage under the
 * review-photo prefix — i.e. an object createReviewImageUploads could
 * have minted. The create-review endpoint runs every submitted image
 * URL through this before persisting it on Review.images: storage
 * unconfigured, a foreign host, or a non-review key all fail closed.
 */
export async function isStoreReviewImageUrl(url: string): Promise<boolean> {
  const config = await resolveStorageConfig();
  if (config === null) return false;
  return url.startsWith(`${config.publicBaseUrl}/reviews/`);
}

/* ------------------------------------------------------------------ */
/* Digital product files (wave 15) — presigned PUT tickets + GET       */
/* ------------------------------------------------------------------ */

export type CreateDigitalUploadsResult =
  | { ok: true; uploads: DigitalUploadTicket[] }
  | { ok: false; code: "STORAGE_NOT_CONFIGURED"; message: string }
  | { ok: false; code: "INVALID_FILE"; message: string };

/**
 * Validate a digital-file batch and mint one presigned PUT ticket per
 * file, under the `digital/` prefix. Same honesty rule as images: no
 * storage config -> STORAGE_NOT_CONFIGURED and nothing is signed.
 * Digital files are never public — the ticket deliberately carries no
 * publicUrl; downloads happen only via DownloadGrant presigned GETs.
 */
export async function createDigitalFileUploads(input: {
  productSlug?: string | null;
  files: UploadFileRequest[];
}): Promise<CreateDigitalUploadsResult> {
  if (input.files.length === 0) {
    return { ok: false, code: "INVALID_FILE", message: "কোনো ফাইল পাঠানো হয়নি।" };
  }
  if (input.files.length > MAX_DIGITAL_UPLOADS_PER_REQUEST) {
    return {
      ok: false,
      code: "INVALID_FILE",
      message: `একবারে সর্বোচ্চ ${MAX_DIGITAL_UPLOADS_PER_REQUEST}টি ফাইল আপলোড করা যাবে।`,
    };
  }
  for (const file of input.files) {
    if (!isAllowedDigitalMime(file.contentType)) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `অসমর্থিত ফাইলের ধরন: ${file.filename} (${file.contentType || "unknown"}) — ZIP, PDF, EPUB বা BIN ব্যবহার করুন।`,
      };
    }
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes <= 0 || file.sizeBytes > MAX_DIGITAL_FILE_BYTES) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `${file.filename}: ফাইলের আকার 0-এর বেশি এবং সর্বোচ্চ ${MAX_DIGITAL_FILE_BYTES / (1024 * 1024)} MB হতে হবে।`,
      };
    }
    if (typeof file.filename !== "string" || file.filename.trim() === "") {
      return { ok: false, code: "INVALID_FILE", message: "ফাইলের নাম আবশ্যক।" };
    }
  }

  const resolution = await resolveStorageConfigDetailed();
  const config = resolution.config;
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message: storageConfigFailureMessage(resolution),
    };
  }

  const slug = sanitizeSlug(input.productSlug);
  const uploads: DigitalUploadTicket[] = input.files.map((file) => {
    const safeName = file.filename
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "file";
    const key = `digital/${slug}/${Date.now()}-${randomBytes(4).toString("hex")}-${safeName}`;
    return {
      filename: file.filename,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      storageKey: key,
      uploadUrl: presignPutObject({ config, key, contentType: file.contentType, sizeBytes: file.sizeBytes }),
      expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
    };
  });
  return { ok: true, uploads };
}

/* ------------------------------------------------------------------ */
/* Media library (wave W1) — presigned PUT tickets under `media/`      */
/* ------------------------------------------------------------------ */

/** The library accepts the image allowlist plus the documents and
 *  videos a shop actually publishes (tight list — nothing else).
 *  Wave M7 widened the original image+PDF list with MP4/WebM video
 *  and ZIP files. Videos are stored and served exactly as uploaded —
 *  there is NO transcoding anywhere in the pipeline. */
export const MEDIA_PDF_MIME = "application/pdf";
/** One ticket request covers originals AND their renditions, so the
 *  library batch cap is higher than the product-image cap: 10 files
 *  with thumb+medium renditions each = 30 tickets worst case. */
export const MAX_MEDIA_UPLOADS_PER_REQUEST = 30;

export function isAllowedMediaMime(contentType: string): boolean {
  const mime = (contentType ?? "").toLowerCase();
  return isAllowedImageMime(mime) || MEDIA_FILE_MIME_TYPES.has(mime) || MEDIA_VIDEO_MIME_TYPES.has(mime);
}

/** Slugify a library folder name into a single safe path segment
 *  ("general" when the folder is empty or has no slug-safe chars). */
export function mediaFolderSlug(folder: string | null | undefined): string {
  const slug = (folder ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "general";
}

function mediaSafeName(filename: string): string {
  return (
    filename
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/-\./g, ".")
      .replace(/^-+|-+$/g, "") || "file"
  );
}

/** Object key for one library original:
 *  `media/<folder-slug>/<Date.now()>-<rand>-<safeName>` — the same
 *  timestamp + random-infix discipline as the digital-file keys, so
 *  two same-named uploads never collide. */
export function buildMediaKey(folder: string | null | undefined, filename: string): string {
  return `media/${mediaFolderSlug(folder)}/${Date.now()}-${randomBytes(4).toString("hex")}-${mediaSafeName(filename)}`;
}

/** Object key for one PRIVATE library original (wave M9):
 *  `private/<folder-slug>/<Date.now()>-<rand>-<safeName>`. Objects
 *  under this prefix are never linked directly — the MediaAsset
 *  row's url is the authenticated app route, which presigns a
 *  short-lived GET per authorized request. NOTE: this is the
 *  app-layer gate; the bucket policy must ALSO not publicly serve
 *  the `private/` prefix for storage-layer privacy (the public
 *  base URL must not expose it — see the M9 notes in
 *  src/media/service.ts). */
export function buildPrivateMediaKey(folder: string | null | undefined, filename: string): string {
  return `private/${mediaFolderSlug(folder)}/${Date.now()}-${randomBytes(4).toString("hex")}-${mediaSafeName(filename)}`;
}

/** Rendition key derived from an original's key, matching the
 *  buildMediaVariants naming in media.ts: `<stem>-thumb.webp` (320w)
 *  / `<stem>-medium.webp` (800w) / `<stem>-large.webp` (1600w, M2). */
export function buildMediaVariantKey(originalKey: string, variant: "thumb" | "medium" | "large"): string {
  const stem = originalKey.replace(/\.[a-z0-9]+$/i, "");
  return `${stem}-${variant}.webp`;
}

/** The public URL an object key is served from (same derivation the
 *  ticket minters use for `publicUrl`). */
export function mediaPublicUrl(config: StorageConfig, key: string): string {
  return `${config.publicBaseUrl}/${encodeKeyPath(key)}`;
}

export interface MediaUploadFileRequest extends UploadFileRequest {
  /** For a rendition file: the `filename` of the original IN THE SAME
   *  batch it is a rendition of. The rendition's key is derived from
   *  that original's minted key (buildMediaVariantKey), so the client
   *  never invents storage keys. */
  variantOf?: string | null;
  /** Which rendition this file is; required when variantOf is set. */
  variant?: "thumb" | "medium" | "large" | null;
  /** Wave M2 (variant regeneration): the STORAGE KEY of an original
   *  that already exists in the library, when this file is a
   *  rendition of it. Mutually exclusive with variantOf — the
   *  rendition key derives from this key via buildMediaVariantKey,
   *  so no new original is minted. The service layer verifies a
   *  live MediaAsset actually owns the key (fail-closed). */
  variantOfKey?: string | null;
}

/**
 * Validate a media-library batch and mint one presigned PUT ticket per
 * file (originals + client-generated renditions). Same honesty rule
 * as every other minter here: no storage config -> STORAGE_NOT_
 * CONFIGURED and nothing is signed; any invalid file rejects the
 * WHOLE batch. Renditions (WebP stills, including video posters)
 * obey the 5 MB signed cap; originals obey the per-kind cap of
 * maxMediaBytesForMime (wave M7): images 5 MB, documents/files
 * 25 MB, video 200 MB.
 */
export async function createMediaUploads(input: {
  folder?: string | null;
  /** Wave M9: "private" mints original keys under the `private/`
   *  prefix (rendition keys derive from the original, so they land
   *  under the same prefix). Default "public" — the `media/` prefix
   *  every earlier wave used. */
  visibility?: "public" | "private";
  files: MediaUploadFileRequest[];
}): Promise<CreateUploadsResult> {
  const visibility = input.visibility === "private" ? "private" : "public";
  if (input.files.length === 0) {
    return { ok: false, code: "INVALID_FILE", message: "কোনো ফাইল পাঠানো হয়নি।" };
  }
  if (input.files.length > MAX_MEDIA_UPLOADS_PER_REQUEST) {
    return {
      ok: false,
      code: "INVALID_FILE",
      message: `একবারে সর্বোচ্চ ${MAX_MEDIA_UPLOADS_PER_REQUEST}টি ফাইল আপলোড করা যাবে।`,
    };
  }
  const originalNames = new Set(
    input.files.filter((f) => !f.variantOf && !f.variantOfKey).map((f) => f.filename),
  );
  for (const file of input.files) {
    if (typeof file.filename !== "string" || file.filename.trim() === "") {
      return { ok: false, code: "INVALID_FILE", message: "ফাইলের নাম আবশ্যক।" };
    }
    if (!isAllowedMediaMime(file.contentType)) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `অসমর্থিত ফাইলের ধরন: ${file.filename} (${file.contentType || "unknown"}) — JPEG, PNG, WebP, AVIF, PDF, MP4, WebM বা ZIP ব্যবহার করুন।`,
      };
    }
    // Renditions keep the uniform 5 MB cap; originals use the
    // per-kind cap (image 5 MB / file 25 MB / video 200 MB, M7).
    const isRendition = Boolean(file.variantOf || file.variantOfKey);
    const maxBytes = isRendition ? MAX_UPLOAD_BYTES : maxMediaBytesForMime(file.contentType);
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes <= 0 || file.sizeBytes > maxBytes) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `${file.filename}: ফাইলের আকার 0-এর বেশি এবং সর্বোচ্চ ${maxBytes / (1024 * 1024)} MB হতে হবে।`,
      };
    }
    if (file.variantOf && file.variantOfKey) {
      return {
        ok: false,
        code: "INVALID_FILE",
        message: `${file.filename}: rendition-এর জন্য variantOf ও variantOfKey একসাথে দেওয়া যাবে না।`,
      };
    }
    if (file.variantOf || file.variantOfKey) {
      if (file.variantOf && !originalNames.has(file.variantOf)) {
        return {
          ok: false,
          code: "INVALID_FILE",
          message: `${file.filename}: rendition-এর মূল ফাইল (${file.variantOf}) একই ব্যাচে নেই।`,
        };
      }
      if (
        file.variantOfKey &&
        ((!file.variantOfKey.startsWith("media/") && !file.variantOfKey.startsWith("private/")) ||
          file.variantOfKey.includes(".."))
      ) {
        return {
          ok: false,
          code: "INVALID_FILE",
          message: `${file.filename}: rendition-এর মূল ফাইলের key সঠিক নয়।`,
        };
      }
      if (file.variant !== "thumb" && file.variant !== "medium" && file.variant !== "large") {
        return {
          ok: false,
          code: "INVALID_FILE",
          message: `${file.filename}: rendition-এর ধরন thumb, medium বা large হতে হবে।`,
        };
      }
      if ((file.contentType ?? "").toLowerCase() !== "image/webp") {
        return {
          ok: false,
          code: "INVALID_FILE",
          message: `${file.filename}: rendition অবশ্যই WebP হতে হবে।`,
        };
      }
    }
  }

  const resolution = await resolveStorageConfigDetailed();
  const config = resolution.config;
  if (config === null) {
    return {
      ok: false,
      code: "STORAGE_NOT_CONFIGURED",
      message: storageConfigFailureMessage(resolution),
    };
  }

  // Mint original keys first so renditions can derive from them.
  const originalKeys = new Map<string, string>();
  for (const file of input.files) {
    if (!file.variantOf && !file.variantOfKey) {
      originalKeys.set(
        file.filename,
        visibility === "private"
          ? buildPrivateMediaKey(input.folder, file.filename)
          : buildMediaKey(input.folder, file.filename),
      );
    }
  }
  const uploads: PresignedUploadTicket[] = input.files.map((file) => {
    const key = file.variantOf
      ? buildMediaVariantKey(originalKeys.get(file.variantOf) as string, file.variant as "thumb" | "medium" | "large")
      : file.variantOfKey
        ? buildMediaVariantKey(file.variantOfKey, file.variant as "thumb" | "medium" | "large")
        : (originalKeys.get(file.filename) as string);
    return {
      filename: file.filename,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      key,
      uploadUrl: presignPutObject({ config, key, contentType: file.contentType, sizeBytes: file.sizeBytes }),
      publicUrl: mediaPublicUrl(config, key),
      expiresInSeconds: UPLOAD_EXPIRES_SECONDS,
    };
  });
  return { ok: true, uploads };
}

/**
 * True when `url` is a public URL of THIS store's storage under the
 * media-library prefix — the confirm endpoint runs every submitted
 * asset/variant URL through this (fail-closed, same discipline as
 * isStoreReviewImageUrl) so a MediaAsset row can only ever point at
 * an object the library minter could have issued.
 */
export async function isStoreMediaUrl(url: string): Promise<boolean> {
  const config = await resolveStorageConfig();
  if (config === null) return false;
  return url.startsWith(`${config.publicBaseUrl}/media/`);
}

/**
 * True when `url` is the would-be public URL of THIS store's
 * storage under the PRIVATE media prefix (wave M9). Private asset
 * rows never STORE this URL (their url is the authenticated app
 * route) — the confirm flow uses this only as the fail-closed
 * proof that the submitted key/URL pair is one this store's
 * private minter could have issued, exactly like isStoreMediaUrl
 * does for the public prefix.
 */
export async function isStorePrivateMediaUrl(url: string): Promise<boolean> {
  const config = await resolveStorageConfig();
  if (config === null) return false;
  return url.startsWith(`${config.publicBaseUrl}/private/`);
}

/**
 * Presign a GET for one object (wave 15 download grants). Host-only
 * signed headers — a GET carries no content headers to bind. Returns
 * null when storage is not configured (the caller answers honestly
 * instead of redirecting nowhere).
 */
export function presignGetObject(input: {
  config: StorageConfig;
  key: string;
  expiresInSeconds?: number;
}): string {
  const { config, key } = input;
  const expires = input.expiresInSeconds ?? 900;

  const endpointUrl = new URL(config.endpoint);
  const host = `${config.bucket}.${endpointUrl.host}`;
  const basePath = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${basePath}/${encodeKeyPath(key)}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const signedHeaders = "host";

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k] as string)}`)
    .join("&");

  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", deriveSigningKey(config.secretAccessKey, dateStamp, config.region))
    .update(stringToSign, "utf8")
    .digest("hex");

  const scheme = endpointUrl.protocol.replace(/:$/, "");
  return `${scheme}://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
