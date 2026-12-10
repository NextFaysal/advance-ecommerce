import { createHmac, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  normalizeAffiliateCode,
  sanitizeLandingPath,
  sanitizeReferrer,
} from "@/loyalty/attribution";
import { recordAffiliateClick } from "@/loyalty/money-db";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * POST /api/v1/public/affiliate/click — Phase 6 click recording.
 *
 * The storefront shell's <AffiliateCapture> fires this when a visitor
 * lands with ?aff=CODE; the returned clickId is stored via
 * storeAffiliateClick and forwarded by checkout as affiliateClickId,
 * so the order-create transaction can freeze click-proof attribution
 * (partner match + server-side window + not-yet-converted) on
 * Order.affiliateClickId and mark the click converted.
 *
 * Guards, in order:
 *   - body shape (zod) + code normalization — malformed = 400;
 *   - rate limit per (IP, code): 30/hour, plus 120/hour per IP
 *     across codes (shared Redis limiter, memory fallback) — 429;
 *   - domain recordAffiliateClick: module.loyalty flag ON and an
 *     ACTIVE, non-deleted partner only, deduped per (partner,
 *     ipHash, userAgentHash) inside config clickDedupeMinutes
 *     (default 30) so refreshes/bots cannot mint fresh windows.
 *
 * PRIVACY: raw IP / user-agent are NEVER stored or logged — only
 * HMAC-SHA256 hashes keyed by a server secret (SETTINGS_ENCRYPTION_KEY
 * / AUTH_ENCRYPTION_KEY when configured; otherwise a per-process
 * random salt, which keeps hashes irreversible at the cost of
 * dedupe resetting on restart). Landing path / referrer are stored
 * query-stripped (see sanitize* in src/loyalty/attribution.ts).
 *
 * The response never distinguishes "partner unknown/inactive" from
 * "programme off": both are 200 { recorded: false } — no partner
 * enumeration oracle, and capture stays best-effort for the client.
 * POST only: a GET would let crawlers/prefetchers mint clicks.
 */

const bodySchema = z.object({
  code: z.string().max(64),
  landingPath: z.string().max(500).optional(),
  referrer: z.string().max(500).optional(),
});

const PER_CODE_LIMIT = 30;
const PER_IP_LIMIT = 120;
const WINDOW_MS = 60 * 60 * 1000;

let processSalt: string | null = null;
function hashKey(): string {
  const configured =
    process.env.SETTINGS_ENCRYPTION_KEY || process.env.AUTH_ENCRYPTION_KEY;
  if (configured) return `affiliate-click:${configured}`;
  processSalt ??= randomBytes(32).toString("hex");
  return `affiliate-click:${processSalt}`;
}

function hashValue(value: string): string {
  return createHmac("sha256", hashKey()).update(value, "utf8").digest("hex");
}

export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid click payload." } },
      { status: 400 },
    );
  }
  const code = normalizeAffiliateCode(parsed.data.code);
  if (!code) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid affiliate code." } },
      { status: 400 },
    );
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "unknown";
  const userAgent = req.headers.get("user-agent") ?? "";
  const ipHash = hashValue(`ip:${ip}`);
  const userAgentHash = userAgent ? hashValue(`ua:${userAgent}`) : null;

  const [perCode, perIp] = await Promise.all([
    checkRateLimit(`affiliate-click:${ipHash}:${code}`, PER_CODE_LIMIT, WINDOW_MS),
    checkRateLimit(`affiliate-click:${ipHash}`, PER_IP_LIMIT, WINDOW_MS),
  ]);
  if (!perCode.allowed || !perIp.allowed) {
    const retryAfterSeconds = Math.max(
      perCode.retryAfterSeconds,
      perIp.retryAfterSeconds,
    );
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Too many affiliate click requests.",
          retryAfterSeconds,
        },
      },
      { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
    );
  }

  try {
    const result = await recordAffiliateClick({
      code,
      landingPath: sanitizeLandingPath(parsed.data.landingPath),
      referrer: sanitizeReferrer(parsed.data.referrer),
      userAgentHash,
      ipHash,
    });
    if (result.status === "RECORDED" || result.status === "DEDUPED") {
      return NextResponse.json({
        data: {
          recorded: true,
          deduped: result.status === "DEDUPED",
          clickId: result.clickId,
          code,
          expiresAt: result.expiresAt,
        },
        meta: { persistence: "database" },
      });
    }
    // DISABLED (flag OFF) or PARTNER_INACTIVE — indistinguishable.
    return NextResponse.json({ data: { recorded: false }, meta: {} });
  } catch {
    // Capture is best-effort: a DB failure must not surface as a
    // storefront error, and code-only attribution still works.
    return NextResponse.json({ data: { recorded: false }, meta: {} });
  }
}
