/**
 * Vendor portal auth — ADV-13 (doc 22).
 *
 * Credential: the Vendor row carries NO password/code field (schema
 * audit, 2026-10-26: Vendor = name / ownerName / phone / email /
 * commissionBps / status only). So the portal credential is the
 * vendor's phone number + a one-time code, issued and verified by
 * src/vendors/portal-otp.ts (which mirrors the order-OTP discipline
 * of src/orders/otp.ts: hash-only storage, 6 digits, 10-minute TTL,
 * 5 attempts). The code is delivered over the existing sms-send
 * queue — see portal-otp.ts for the delivery honesty notes.
 *
 * Session: a stateless signed token (HMAC-SHA256 over a JSON payload,
 * keyed with AUTH_ENCRYPTION_KEY / SETTINGS_ENCRYPTION_KEY) in an
 * httpOnly cookie — the exact pattern of the reseller portal
 * (src/reseller/portal-auth.ts). There is still NO session table;
 * the token carries { vid, exp, v }.
 *
 * Revocation (doc 23 wave 54-7): `v` is the vendor portal's token
 * version at issuance, read from the `portal.token_versions`
 * Setting document (src/lib/portal-token-versions.ts). Verification
 * compares it against the CURRENT stored version, so the admin
 * action POST /api/v1/admin/vendors/revoke-sessions — which
 * increments the counter — kills every outstanding vendor token at
 * once on its next request. Tokens issued before the version
 * mechanism existed carry no `v`: they count as version 0 and stay
 * valid ONLY while the counter is still 0, so the first bump
 * retires them too (no grandfathering past an emergency revoke).
 * What still does NOT exist: revoking ONE token — logout clears
 * the cookie, and individual sessions remain unrevocable until
 * expiry or a portal-wide bump. Because verification now reads the
 * counter, create/verify are async; a counter read failure fails
 * closed (verify → null, create → null) rather than honouring an
 * uncheckable token.
 *
 * Per-vendor revocation (Phase 1): the token also carries `sv`, the
 * vendor's own sessionVersion at issuance. Suspend/reject bumps
 * Vendor.sessionVersion (db-store.setVendorStatus), so every token
 * issued before suspension dies; reactivation does NOT reset the
 * version, so old tokens stay dead after reactivation — the vendor
 * must log in again. Tokens issued before `sv` existed count as
 * version 0 and die on the first bump. When the column is absent
 * (pre-migration), the loader returns null and only the status
 * re-check + portal-wide counter apply.
 *
 * Flag policy: isVendorPortalEnabled gates portal ACCESS only.
 * Portal money/product actions must ALSO pass
 * isVendorPortalMoneyEnabled (both flags) — see policy.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { featureFlags } from "../lib/feature-flags";
import { getPortalTokenVersion } from "../lib/portal-token-versions";

export const VENDOR_SESSION_COOKIE = "vendor_session";
export const VENDOR_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Portal access-allowed vendor statuses (RBAC audit M-4, 2026-12-10).
 * The Vendor status enum is PENDING | ACTIVE | SUSPENDED | REJECTED
 * (app/api/v1/admin/vendors/[id]/route.ts). Portal access is allowed
 * for PENDING (the vendor needs the portal to complete onboarding /
 * KYC) and ACTIVE; SUSPENDED and REJECTED are DENIED. Login
 * (src/vendors/portal-otp.ts + the login verify route) and session
 * verification below share this ONE set, so an account suspended or
 * rejected AFTER login loses portal access on its next request
 * instead of keeping it until the 7-day token expires.
 */
export const VENDOR_PORTAL_ALLOWED_STATUSES: readonly string[] = ["PENDING", "ACTIVE"];

export function isVendorPortalStatusAllowed(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && VENDOR_PORTAL_ALLOWED_STATUSES.includes(status);
}

/** Status loader seam for verify (tests inject a fake; production
 *  lazily reads the Vendor row — deleted vendors resolve to null). */
export interface VendorSessionVerifyDeps {
  loadVendorStatus?: (vendorId: string) => Promise<string | null>;
  /** Per-vendor sessionVersion loader; null = column absent /
   *  unknown (check skipped). Defaults to the Vendor row. */
  loadVendorSessionVersion?: (vendorId: string) => Promise<number | null>;
  /** Token-version loader seam (defaults to the Setting-backed
   *  getPortalTokenVersion); tests inject a fake counter. */
  loadTokenVersion?: () => Promise<number>;
}

async function loadVendorStatusFromDb(vendorId: string): Promise<string | null> {
  const { prisma } = await import("@advance-ecommerce/db");
  const row = await prisma.vendor.findFirst({
    where: { id: vendorId, deletedAt: null },
    select: { status: true },
  });
  return row?.status ?? null;
}

async function loadVendorSessionVersionFromDb(vendorId: string): Promise<number | null> {
  const { prisma } = await import("@advance-ecommerce/db");
  try {
    const row = await (prisma.vendor as unknown as {
      findFirst(args: unknown): Promise<Record<string, unknown> | null>;
    }).findFirst({
      where: { id: vendorId, deletedAt: null },
      select: { sessionVersion: true },
    });
    return typeof row?.sessionVersion === "number" ? row.sessionVersion : null;
  } catch (err) {
    // Pre-migration client/DB has no sessionVersion column: skip the
    // per-vendor check (status re-check still revokes suspended
    // vendors). Any other failure fails closed via the caller.
    if (String(err).includes("sessionVersion")) return null;
    throw err;
  }
}

/**
 * Portal gate: module.vendor_portal (seeded OFF) is its OWN flag, so
 * an install can run the admin multi-vendor module without exposing
 * vendor logins. Read through the unified flag store — the same
 * store the feature-flags API PATCHes.
 */
export function isVendorPortalEnabled(): boolean {
  return featureFlags.isFeatureEnabled("module.vendor_portal");
}

/** Portal money/product actions need BOTH flags (policy.ts). */
export function isVendorPortalMoneyEnabled(): boolean {
  return isVendorPortalEnabled()
    && featureFlags.isFeatureEnabled("module.multi_vendor");
}

function sessionSecret(): string | null {
  return process.env.AUTH_ENCRYPTION_KEY ?? process.env.SETTINGS_ENCRYPTION_KEY ?? null;
}

/** True when the portal can issue sessions at all (a signing key exists). */
export function isVendorPortalAuthConfigured(): boolean {
  return sessionSecret() !== null;
}

interface SessionPayload {
  vid: string;
  exp: number;
  /** Portal token version at issuance (wave 54-7). Absent on tokens
   *  issued before the version mechanism existed — those count as
   *  version 0 at verification time. */
  v?: number;
  /** Vendor.sessionVersion at issuance (Phase 1). Absent on older
   *  tokens — counts as 0, dies on the first suspend bump. */
  sv?: number;
}

function sign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

export async function createVendorSessionToken(
  vendorId: string,
  nowMs: number = Date.now(),
  deps: VendorSessionVerifyDeps = {},
): Promise<string | null> {
  const secret = sessionSecret();
  if (!secret) return null;
  let version: number;
  let sessionVersion: number | null;
  try {
    version = await getPortalTokenVersion("vendor");
    sessionVersion = await (deps.loadVendorSessionVersion
      ?? loadVendorSessionVersionFromDb)(vendorId);
  } catch {
    // Fail closed: never mint a token we cannot version-stamp.
    return null;
  }
  const payload: SessionPayload = {
    vid: vendorId, exp: nowMs + VENDOR_SESSION_TTL_MS, v: version,
    ...(sessionVersion !== null ? { sv: sessionVersion } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

/** Verify a session token; returns the vendor id or null (bad sig /
 *  expired / malformed / revoked by a portal token-version bump /
 *  version counter unreadable / account no longer in a portal-allowed
 *  status — RBAC audit M-4: the account's CURRENT status is re-checked
 *  on every verification, and a status-read failure fails closed). */
export async function verifyVendorSessionToken(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  deps: VendorSessionVerifyDeps = {},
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
  if (typeof payload.vid !== "string" || typeof payload.exp !== "number") return null;
  if (payload.exp <= nowMs) return null;
  let currentVersion: number;
  try {
    currentVersion = await (deps.loadTokenVersion ?? (() => getPortalTokenVersion("vendor")))();
  } catch {
    // Fail closed: a token that cannot be checked against the
    // revocation counter is not honoured.
    return null;
  }
  const tokenVersion = typeof payload.v === "number" ? payload.v : 0;
  if (tokenVersion !== currentVersion) return null;
  // M-4 status re-check: a vendor suspended/rejected (or deleted)
  // after issuance must not keep portal access until token expiry.
  let status: string | null;
  try {
    status = await (deps.loadVendorStatus ?? loadVendorStatusFromDb)(payload.vid);
  } catch {
    // Fail closed: a token whose account status cannot be checked
    // is not honoured.
    return null;
  }
  if (!isVendorPortalStatusAllowed(status)) return null;
  // Per-vendor sessionVersion: suspend/reject bump kills tokens
  // issued before it; reactivation never revives them.
  let currentSessionVersion: number | null;
  try {
    currentSessionVersion = await (deps.loadVendorSessionVersion
      ?? loadVendorSessionVersionFromDb)(payload.vid);
  } catch {
    return null; // fail closed
  }
  if (currentSessionVersion !== null) {
    const tokenSessionVersion = typeof payload.sv === "number" ? payload.sv : 0;
    if (tokenSessionVersion !== currentSessionVersion) return null;
  }
  return payload.vid;
}

export function vendorSessionCookieOptions(maxAgeSeconds: number): {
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
