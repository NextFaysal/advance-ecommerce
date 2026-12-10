/**
 * Import from URL — SERVER side (media wave M5).
 *
 * An admin pastes an external image URL; THIS server fetches it,
 * stores the bytes in the shop's R2/S3 bucket, and registers a
 * MediaAsset. Because the server fetches an arbitrary URL, the
 * fetcher is an SSRF boundary and is built fail-closed:
 *
 *  - http/https only; URLs with embedded credentials are refused.
 *  - The host is resolved (node:dns, ALL addresses) BEFORE every
 *    request — including every redirect hop — and if ANY resolved
 *    address is private / loopback / link-local / reserved, the
 *    fetch is refused. IP literals are checked directly. This also
 *    covers DNS names that merely point at internal addresses
 *    (e.g. "localhost" or a public name bound to 169.254.169.254).
 *  - Redirects are followed MANUALLY (max 5), re-validating the
 *    target each hop — fetch's automatic redirect handling would
 *    skip the per-hop check.
 *  - The body is capped at 25 MB: an oversize Content-Length is
 *    refused up front, and the streamed read aborts the moment the
 *    cap is crossed (a lying/absent length cannot smuggle more in).
 *  - The response must be image/* AND one of the library's allowed
 *    image types (JPEG/PNG/WebP/AVIF) — the specific failure is
 *    reported, never a generic "invalid".
 *  - One 20 s deadline covers the whole operation.
 *
 * Known residual risk (documented, accepted): DNS rebinding between
 * the check and the connect (TOCTOU) cannot be fully closed with
 * fetch, which does not allow pinning the validated address. The
 * window is one request and the feature is admin-only.
 *
 * Variants: NONE are generated here — the server has no image
 * library to make WebP renditions. The imported asset stores the
 * original only; the library's "generate missing variants" bulk
 * action (wave M2) fills thumb/medium/large in later, client-side.
 * The stored hash IS trustworthy for imports: the server holds the
 * bytes, so the SHA-256 is computed here, not client-supplied.
 */
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isAllowedImageMime } from "@/catalog/media";
import {
  buildMediaKey,
  mediaPublicUrl,
  putStorageObject,
  resolveStorageConfig,
} from "@/catalog/media-server";
import { confirmMediaAsset, type MediaAssetRow } from "./service";

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_REDIRECTS = 5;
const FETCH_DEADLINE_MS = 20_000;
const MAX_URL_LENGTH = 2048;

export type MediaImportErrorCode =
  | "INVALID_URL"
  | "BLOCKED_URL"
  | "DNS_FAILED"
  | "FETCH_FAILED"
  | "TOO_MANY_REDIRECTS"
  | "NOT_IMAGE"
  | "UNSUPPORTED_IMAGE_TYPE"
  | "TOO_LARGE"
  | "TIMEOUT"
  | "STORAGE_NOT_CONFIGURED"
  | "STORAGE_ERROR";

export class MediaImportError extends Error {
  readonly code: MediaImportErrorCode;
  constructor(code: MediaImportErrorCode, message: string) {
    super(message);
    this.name = "MediaImportError";
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* IP range checks                                                     */
/* ------------------------------------------------------------------ */

/** Blocked IPv4 ranges as [network, prefixLength]: loopback,
 *  RFC-1918 private, link-local (incl. the cloud metadata address
 *  169.254.169.254), CGNAT shared space, IETF special-purpose,
 *  documentation TEST-NETs, benchmarking, multicast and reserved. */
const BLOCKED_IPV4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) return true; // unparseable = fail closed
  for (const [network, prefix] of BLOCKED_IPV4) {
    const net = ipv4ToInt(network) as number;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((value & mask) === (net & mask)) return true;
  }
  return false;
}

/** Expand an IPv6 literal to its eight 16-bit groups, or null. */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4) → two hex groups.
  const v4Tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (v4Tail) {
    const v4 = ipv4ToInt(v4Tail[1] as string);
    if (v4 === null) return null;
    addr = `${addr.slice(0, addr.length - (v4Tail[1] as string).length)}${((v4 >> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const groups: number[] = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };
  const left = parseSide(halves[0] as string);
  const right = halves.length === 2 ? parseSide(halves[1] as string) : [];
  if (left === null || right === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(groups: number[], at: number): string {
  const hi = groups[at] as number;
  const lo = groups[at + 1] as number;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isBlockedIpv6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (g === null) return true; // unparseable = fail closed
  const [first = 0, second = 0] = g as [number, number, ...number[]];
  const isZero = (from: number, to: number) => g.slice(from, to + 1).every((n) => n === 0);
  if (isZero(0, 7)) return true; // :: unspecified
  if (isZero(0, 6) && g[7] === 1) return true; // ::1 loopback
  // IPv4-mapped ::ffff:a.b.c.d — judge by the embedded IPv4.
  if (isZero(0, 4) && g[5] === 0xffff) return isBlockedIpv4(groupsToIpv4(g, 6));
  // NAT64 64:ff9b::/96 and 6to4 2002::/16 — judge by the embedded IPv4.
  if (first === 0x0064 && second === 0xff9b && isZero(2, 5)) return isBlockedIpv4(groupsToIpv4(g, 6));
  if (first === 0x2002) return isBlockedIpv4(groupsToIpv4(g, 1));
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && second === 0x0db8) return true; // 2001:db8::/32 documentation
  if (first === 0x2001 && second === 0x0000) return true; // 2001::/32 Teredo (embeds IPv4)
  if (first === 0x0100 && isZero(1, 3)) return true; // 100::/64 discard-only
  return false;
}

/** True when an IP literal (v4 or v6) is private / loopback /
 *  link-local / reserved — i.e. never a legitimate import source. */
export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true; // not an IP at all = fail closed
}

/**
 * Resolve a hostname and refuse when ANY of its addresses is
 * blocked (a name with one internal address among public ones is a
 * rebinding attempt, not a coincidence). IP literals skip DNS.
 */
async function assertHostIsPublic(hostname: string): Promise<void> {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (isBlockedIp(bare)) {
      throw new MediaImportError("BLOCKED_URL", `The URL points at a blocked address (${bare}).`);
    }
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(bare, { all: true });
  } catch {
    throw new MediaImportError("DNS_FAILED", `The host "${bare}" could not be resolved.`);
  }
  if (addresses.length === 0) {
    throw new MediaImportError("DNS_FAILED", `The host "${bare}" could not be resolved.`);
  }
  for (const { address } of addresses) {
    if (isBlockedIp(address)) {
      throw new MediaImportError(
        "BLOCKED_URL",
        `The host "${bare}" resolves to a blocked address (${address}) — imports from private or internal addresses are not allowed.`,
      );
    }
  }
}

function parseImportUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > MAX_URL_LENGTH) {
    throw new MediaImportError("INVALID_URL", "A valid http(s) URL is required.");
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new MediaImportError("INVALID_URL", "A valid http(s) URL is required.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MediaImportError("INVALID_URL", "Only http:// and https:// URLs can be imported.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new MediaImportError("INVALID_URL", "URLs with embedded credentials cannot be imported.");
  }
  return url;
}

/* ------------------------------------------------------------------ */
/* The guarded fetch                                                   */
/* ------------------------------------------------------------------ */

export interface FetchedExternalImage {
  bytes: Uint8Array;
  contentType: string;
  /** The URL after any redirects — the filename derives from it. */
  finalUrl: URL;
}

async function readBodyWithCap(res: Response, signal: AbortSignal): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_IMPORT_BYTES) {
    throw new MediaImportError(
      "TOO_LARGE",
      `The file is larger than the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
    );
  }
  if (res.body === null) {
    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.byteLength > MAX_IMPORT_BYTES) {
      throw new MediaImportError(
        "TOO_LARGE",
        `The file is larger than the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
      );
    }
    return buffer;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (signal.aborted) throw new MediaImportError("TIMEOUT", "The import timed out.");
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_IMPORT_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new MediaImportError(
        "TOO_LARGE",
        `The file is larger than the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Fetch an external image under the SSRF guard described at the top
 * of this file. Redirects are followed manually so every hop's host
 * is re-resolved and re-checked.
 */
export async function fetchExternalImage(rawUrl: string): Promise<FetchedExternalImage> {
  let url = parseImportUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_DEADLINE_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertHostIsPublic(url.hostname);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "User-Agent": "AdvanceEcommerce-MediaImport/1.0",
            Accept: "image/*",
          },
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new MediaImportError("TIMEOUT", "The import timed out.");
        }
        throw new MediaImportError(
          "FETCH_FAILED",
          `The URL could not be fetched (${error instanceof Error ? error.message : "network error"}).`,
        );
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          throw new MediaImportError("FETCH_FAILED", `The URL redirected (HTTP ${res.status}) without a location.`);
        }
        if (hop === MAX_REDIRECTS) {
          throw new MediaImportError("TOO_MANY_REDIRECTS", `The URL redirected more than ${MAX_REDIRECTS} times.`);
        }
        // The redirect target goes through the SAME validation
        // (protocol, credentials, DNS) at the top of the next hop.
        url = parseImportUrl(new URL(location, url).toString());
        continue;
      }
      if (!res.ok) {
        throw new MediaImportError("FETCH_FAILED", `The URL returned HTTP ${res.status}.`);
      }
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (!contentType.startsWith("image/")) {
        throw new MediaImportError(
          "NOT_IMAGE",
          `The URL did not return an image (content type: ${contentType || "unknown"}).`,
        );
      }
      if (!isAllowedImageMime(contentType)) {
        throw new MediaImportError(
          "UNSUPPORTED_IMAGE_TYPE",
          `The image type ${contentType} is not supported by the library — use JPEG, PNG, WebP or AVIF.`,
        );
      }
      const bytes = await readBodyWithCap(res, controller.signal);
      if (bytes.byteLength === 0) {
        throw new MediaImportError("FETCH_FAILED", "The URL returned an empty file.");
      }
      return { bytes, contentType, finalUrl: url };
    }
    // Unreachable (the loop either returns or throws), but keeps the
    // control flow explicit.
    throw new MediaImportError("TOO_MANY_REDIRECTS", `The URL redirected more than ${MAX_REDIRECTS} times.`);
  } catch (error) {
    if (error instanceof MediaImportError) throw error;
    if (controller.signal.aborted) {
      throw new MediaImportError("TIMEOUT", "The import timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Import: fetch → store → register                                    */
/* ------------------------------------------------------------------ */

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/avif": ".avif",
};

/** Filename for the imported asset: the final URL's last path
 *  segment (stem only), with the extension FORCED to match the
 *  actual content type — a ".gif" name on JPEG bytes would lie. */
function importedFilename(finalUrl: URL, contentType: string): string {
  const segment = finalUrl.pathname.split("/").filter((p) => p !== "").pop() ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep the raw segment; buildMediaKey sanitises it anyway.
  }
  const stem = decoded.replace(/\.[a-z0-9]{1,10}$/i, "").trim() || "imported";
  return `${stem}${EXTENSION_BY_MIME[contentType] ?? ".img"}`;
}

/**
 * Import one external image into the library: guarded fetch, then a
 * server-side PUT to a freshly minted `media/` key, then the SAME
 * fail-closed confirm as browser uploads. No variants are created
 * (see the file header) — the M2 bulk action fills them in later.
 */
export async function importMediaFromUrl(input: {
  url: string;
  folder?: string | null;
  uploadedById?: string | null;
}): Promise<MediaAssetRow> {
  const fetched = await fetchExternalImage(input.url);
  const config = await resolveStorageConfig();
  if (config === null) {
    throw new MediaImportError(
      "STORAGE_NOT_CONFIGURED",
      "Storage is not configured; the fetched image cannot be stored. Set up R2/S3 storage in Admin > Settings first.",
    );
  }
  const filename = importedFilename(fetched.finalUrl, fetched.contentType);
  const folder = input.folder?.trim() ? input.folder.trim().slice(0, 128) : null;
  const key = buildMediaKey(folder, filename);
  const put = await putStorageObject(config, key, fetched.contentType, fetched.bytes);
  if (!put.ok) {
    throw new MediaImportError("STORAGE_ERROR", `The image could not be stored: ${put.message}`);
  }
  // The server holds the bytes, so this hash is computed — and
  // therefore trustworthy, unlike client-supplied upload hashes.
  const hash = createHash("sha256").update(fetched.bytes).digest("hex");
  return confirmMediaAsset({
    storageKey: key,
    url: mediaPublicUrl(config, key),
    filename,
    mimeType: fetched.contentType,
    sizeBytes: fetched.bytes.byteLength,
    width: null,
    height: null,
    folder,
    variants: null,
    hash,
    uploadedById: input.uploadedById ?? null,
  });
}
