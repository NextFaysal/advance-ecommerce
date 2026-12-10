/**
 * Affiliate portal auth — Phase 6 (programme).
 *
 * Credential: phone + portal PIN, mirroring the reseller portal
 * (src/reseller/portal-auth.ts) exactly. The PIN exists only as a
 * scrypt hash (AffiliatePartner.portalPinHash, set/reset by an admin
 * in Phase 2 — SET_PIN); the public attribution code (?aff=CODE) is
 * attribution-only and NEVER authenticates. A partner with no PIN
 * set cannot log in (fail closed). No OTP fallback: the reseller
 * pattern this mirrors is PIN-only, so a forgotten PIN is an admin
 * reset, and the login copy says so.
 *
 * Session: stateless HMAC-SHA256 token { aid, exp, sv } in an
 * httpOnly cookie, keyed with AUTH_ENCRYPTION_KEY /
 * SETTINGS_ENCRYPTION_KEY. `sv` is AffiliatePartner.sessionVersion
 * at issuance (per-partner revocation, like Vendor.sessionVersion):
 * admin SET_PIN / DELETE bump it, and a partner PIN change bumps it
 * too — every other outstanding token dies on its next request, and
 * reactivation never revives an old token. There is no portal-wide
 * counter for affiliates (portal-token-versions covers reseller /
 * vendor only); per-partner sv + the status re-check below are the
 * revocation seam.
 *
 * Verification re-checks the partner row on EVERY request: only
 * ACTIVE, non-deleted partners keep access, so suspension after
 * login cuts access immediately instead of at token expiry. Any
 * read failure fails closed.
 *
 * Flag policy: module.loyalty does NOT gate portal access. Flag OFF
 * blocks NEW liability (application, attribution, commission), but
 * existing balances stay readable and payable (flag.ts rule; admin
 * payout decisions already work while OFF), so a partner must still
 * be able to sign in, see their balance and request payout of
 * already-earned commission. Only /affiliate/apply is flag-gated.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  hashPortalPin,
  isValidPortalPin,
  verifyPortalPin,
} from "../reseller/portal-auth";

export { hashPortalPin, isValidPortalPin, verifyPortalPin };

export const AFFILIATE_SESSION_COOKIE = "affiliate_session";
export const AFFILIATE_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Only ACTIVE partners may use the portal (PENDING applicants have
 *  nothing to see yet; SUSPENDED/REJECTED/DISABLED are cut off). */
export const AFFILIATE_PORTAL_ALLOWED_STATUSES: readonly string[] = ["ACTIVE"];

export function isAffiliatePortalStatusAllowed(
  status: string | null | undefined,
): boolean {
  return (
    status !== null &&
    status !== undefined &&
    AFFILIATE_PORTAL_ALLOWED_STATUSES.includes(status)
  );
}

export interface AffiliateSessionPartner {
  status: string;
  sessionVersion: number;
  deletedAt: Date | null;
}

/** Partner loader seam for create/verify (tests inject a fake;
 *  production lazily reads the AffiliatePartner row). */
export interface AffiliateSessionDeps {
  loadPartner?: (partnerId: string) => Promise<AffiliateSessionPartner | null>;
}

async function loadPartnerFromDb(
  partnerId: string,
): Promise<AffiliateSessionPartner | null> {
  const { prisma } = await import("@advance-ecommerce/db");
  const row = await prisma.affiliatePartner.findUnique({
    where: { id: partnerId },
    select: { status: true, sessionVersion: true, deletedAt: true },
  });
  return row ?? null;
}

function sessionSecret(): string | null {
  return process.env.AUTH_ENCRYPTION_KEY ?? process.env.SETTINGS_ENCRYPTION_KEY ?? null;
}

/** True when the portal can issue sessions at all (a signing key exists). */
export function isAffiliatePortalAuthConfigured(): boolean {
  return sessionSecret() !== null;
}

interface SessionPayload {
  aid: string;
  exp: number;
  /** AffiliatePartner.sessionVersion at issuance. */
  sv: number;
}

function sign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

/**
 * Mint a session token stamped with the partner's CURRENT
 * sessionVersion. `sessionVersionOverride` lets the PIN-change flow
 * reissue for the just-bumped version without a re-read. Returns
 * null (fail closed) when unconfigured or the partner cannot be
 * loaded / is not portal-allowed.
 */
export async function createAffiliateSessionToken(
  partnerId: string,
  nowMs: number = Date.now(),
  deps: AffiliateSessionDeps & { sessionVersionOverride?: number } = {},
): Promise<string | null> {
  const secret = sessionSecret();
  if (!secret) return null;
  let sv = deps.sessionVersionOverride;
  if (sv === undefined) {
    let partner: AffiliateSessionPartner | null;
    try {
      partner = await (deps.loadPartner ?? loadPartnerFromDb)(partnerId);
    } catch {
      return null;
    }
    if (!partner || partner.deletedAt || !isAffiliatePortalStatusAllowed(partner.status)) {
      return null;
    }
    sv = partner.sessionVersion;
  }
  const payload: SessionPayload = { aid: partnerId, exp: nowMs + AFFILIATE_SESSION_TTL_MS, sv };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

/** Verify a session token; returns the partner id or null (bad sig /
 *  expired / malformed / sessionVersion bumped since issuance /
 *  partner no longer ACTIVE or deleted / row unreadable). */
export async function verifyAffiliateSessionToken(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  deps: AffiliateSessionDeps = {},
): Promise<string | null> {
  if (!token) return null;
  const secret = sessionSecret();
  if (!secret) return null;
  const [payloadB64, signature] = token.split(".");
  if (!payloadB64 || !signature) return null;
  const expected = sign(payloadB64, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as SessionPayload;
  } catch {
    return null;
  }
  if (
    typeof payload.aid !== "string" ||
    typeof payload.exp !== "number" ||
    typeof payload.sv !== "number"
  ) {
    return null;
  }
  if (payload.exp <= nowMs) return null;
  let partner: AffiliateSessionPartner | null;
  try {
    partner = await (deps.loadPartner ?? loadPartnerFromDb)(payload.aid);
  } catch {
    // Fail closed: a token whose account cannot be checked is not honoured.
    return null;
  }
  if (!partner || partner.deletedAt) return null;
  if (!isAffiliatePortalStatusAllowed(partner.status)) return null;
  if (payload.sv !== partner.sessionVersion) return null;
  return payload.aid;
}

export function affiliateSessionCookieOptions(maxAgeSeconds: number): {
  httpOnly: true;
  sameSite: "lax";
  path: string;
  secure: boolean;
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: maxAgeSeconds,
  };
}
