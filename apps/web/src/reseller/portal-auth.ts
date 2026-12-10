/**
 * Reseller portal auth — ADV-12 v1; credential replaced in audit
 * wave F1b (2026-12-07).
 *
 * Credential: the reseller signs in with their phone number + a
 * portal PIN that exists ONLY as a scrypt hash (Reseller.portalPinHash,
 * the platform's hashPassword format from src/lib/auth.ts). An admin
 * sets/resets the PIN from the resellers admin panel; the reseller
 * never picks it through any public flow.
 *
 * The v1 credential — the PUBLIC attribution code (?ref=CODE) — was
 * removed as a login factor: the code travels in share links anyone
 * can see, so it identified the reseller but could never prove
 * identity (audit critical: portal login = phone + public code).
 * The code is now attribution-only. Resellers whose portalPinHash is
 * still NULL cannot log in at all (fail closed) until an admin sets
 * a PIN for them.
 *
 * Session: a stateless signed token (HMAC-SHA256 over a JSON payload,
 * keyed with AUTH_ENCRYPTION_KEY / SETTINGS_ENCRYPTION_KEY) in an
 * httpOnly cookie. There is still NO session table — the token
 * carries { rid, exp, v }.
 *
 * Revocation (doc 23 wave 54-7): `v` is the reseller portal's token
 * version at issuance, read from the `portal.token_versions`
 * Setting document (src/lib/portal-token-versions.ts). Verification
 * compares it against the CURRENT stored version, so the admin
 * action POST /api/v1/admin/resellers/revoke-sessions — which
 * increments the counter — kills every outstanding reseller token
 * at once on its next request. Tokens issued before the version
 * mechanism existed carry no `v`: they count as version 0 and stay
 * valid ONLY while the counter is still 0, so the first bump
 * retires them too (no grandfathering past an emergency revoke).
 * What still does NOT exist: revoking ONE token — logout clears
 * the cookie, and individual sessions remain unrevocable until
 * expiry or a portal-wide bump. A DB session table (like customer
 * sessions) remains the upgrade if per-token revocation is needed.
 * Because verification now reads the counter, create/verify are
 * async; a counter read failure fails closed (verify → null,
 * create → null) rather than honouring an uncheckable token.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { hashPassword, verifyPassword } from "../lib/auth";
import { getPortalTokenVersion } from "../lib/portal-token-versions";

export const RESELLER_SESSION_COOKIE = "reseller_session";
export const RESELLER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Portal access-allowed reseller statuses (RBAC audit M-4,
 * 2026-12-10). The Reseller status enum is ACTIVE | SUSPENDED |
 * PENDING_APPROVAL (src/reseller/types.ts), and portal login already
 * requires ACTIVE (app/api/v1/public/reseller/login/route.ts).
 * Session verification below shares that rule: only ACTIVE resellers
 * keep portal access, so a reseller suspended after login loses
 * access on the next request instead of keeping it until the 7-day
 * token expires.
 */
export const RESELLER_PORTAL_ALLOWED_STATUSES: readonly string[] = ["ACTIVE"];

export function isResellerPortalStatusAllowed(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && RESELLER_PORTAL_ALLOWED_STATUSES.includes(status);
}

/** Status loader seam for verify (tests inject a fake; production
 *  lazily reads the Reseller row — missing rows resolve to null). */
export interface ResellerSessionVerifyDeps {
  loadResellerStatus?: (resellerId: string) => Promise<string | null>;
  /** Token-version loader seam (defaults to the Setting-backed
   *  getPortalTokenVersion); tests inject a fake counter. */
  loadTokenVersion?: () => Promise<number>;
}

async function loadResellerStatusFromDb(resellerId: string): Promise<string | null> {
  const { prisma } = await import("@advance-ecommerce/db");
  const row = await prisma.reseller.findUnique({
    where: { id: resellerId },
    select: { status: true },
  });
  return row?.status ?? null;
}

function sessionSecret(): string | null {
  return process.env.AUTH_ENCRYPTION_KEY ?? process.env.SETTINGS_ENCRYPTION_KEY ?? null;
}

/** True when the portal can issue sessions at all (a signing key exists). */
export function isPortalAuthConfigured(): boolean {
  return sessionSecret() !== null;
}

/** Portal PIN shape: 4–8 digits. The admin sets it in the panel and
 *  hands it to the reseller out-of-band (phone call / in person) —
 *  it is never displayed again after setting. */
export const PORTAL_PIN_PATTERN = /^\d{4,8}$/;

export function isValidPortalPin(pin: string): boolean {
  return PORTAL_PIN_PATTERN.test(pin);
}

/** Hash a portal PIN for storage (scrypt, src/lib/auth.ts format). */
export function hashPortalPin(pin: string): string {
  return hashPassword(pin);
}

/**
 * Verify a submitted PIN against the stored hash. A NULL hash (no
 * PIN set yet) NEVER verifies — portal login fails closed until an
 * admin sets a PIN. verifyPassword is timing-safe on the digest.
 */
export function verifyPortalPin(storedHash: string | null | undefined, submitted: string): boolean {
  if (!storedHash || !submitted) return false;
  return verifyPassword(submitted, storedHash);
}

interface SessionPayload {
  rid: string;
  exp: number;
  /** Portal token version at issuance (wave 54-7). Absent on tokens
   *  issued before the version mechanism existed — those count as
   *  version 0 at verification time. */
  v?: number;
}

function sign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

export async function createResellerSessionToken(resellerId: string, nowMs: number = Date.now()): Promise<string | null> {
  const secret = sessionSecret();
  if (!secret) return null;
  let version: number;
  try {
    version = await getPortalTokenVersion("reseller");
  } catch {
    // Fail closed: never mint a token we cannot version-stamp.
    return null;
  }
  const payload: SessionPayload = { rid: resellerId, exp: nowMs + RESELLER_SESSION_TTL_MS, v: version };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

/** Verify a session token; returns the reseller id or null (bad sig /
 *  expired / malformed / revoked by a portal token-version bump /
 *  version counter unreadable / account no longer ACTIVE — RBAC
 *  audit M-4: the account's CURRENT status is re-checked on every
 *  verification, and a status-read failure fails closed). */
export async function verifyResellerSessionToken(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  deps: ResellerSessionVerifyDeps = {},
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
  if (typeof payload.rid !== "string" || typeof payload.exp !== "number") return null;
  if (payload.exp <= nowMs) return null;
  let currentVersion: number;
  try {
    currentVersion = await (deps.loadTokenVersion ?? (() => getPortalTokenVersion("reseller")))();
  } catch {
    // Fail closed: a token that cannot be checked against the
    // revocation counter is not honoured.
    return null;
  }
  const tokenVersion = typeof payload.v === "number" ? payload.v : 0;
  if (tokenVersion !== currentVersion) return null;
  // M-4 status re-check: a reseller suspended (or otherwise no
  // longer ACTIVE) after issuance must not keep portal access
  // until token expiry.
  let status: string | null;
  try {
    status = await (deps.loadResellerStatus ?? loadResellerStatusFromDb)(payload.rid);
  } catch {
    // Fail closed: a token whose account status cannot be checked
    // is not honoured.
    return null;
  }
  if (!isResellerPortalStatusAllowed(status)) return null;
  return payload.rid;
}

export function resellerSessionCookieOptions(maxAgeSeconds: number): {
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
