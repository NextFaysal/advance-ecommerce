// Admin API edge gate (Wave E, audit item 13) — PURE decision logic
// for the middleware presence check on /api/v1/admin/*. Kept in a
// dependency-free module (same pattern as src/privacy/maintenance-core)
// so it can be unit-tested outside the edge runtime.
//
// What this is: defence-in-depth ONLY. The matcher in middleware.ts
// historically excluded api/ entirely, so admin API routes had no edge
// layer at all and relied wholly on per-route self-guarding
// (validateSessionToken + requirePermission). This gate adds the edge
// layer: a request with NO admin_session cookie at all is rejected
// with a 401 JSON envelope before it reaches the route. A request WITH
// the cookie passes through untouched — middleware never trusts the
// cookie VALUE (it cannot validate tokens against the DB at the edge);
// every route keeps doing its own full session validation + permission
// check exactly as before.
//
// Exclusions (paths that must stay reachable with no admin_session
// cookie) — each verified against the route tree on 2026-12-10:
//
//  PUBLIC_ADMIN_API_PATHS — the pre-session auth flow. The caller has
//  no admin_session yet BY DESIGN; each route carries its own
//  credential + defences:
//   - auth/login: password login (rate limit + IP rules in-route);
//     ISSUES the admin_session cookie.
//   - auth/accept-invite: PUBLIC by design — the one-time invite token
//     in the body IS the credential (hash-compared + burned in-route).
//   - auth/verify-2fa: mid-login step; authenticates via the signed
//     admin_pending_2fa cookie set by login, NOT admin_session.
//   - auth/passkey/login/options + auth/passkey/login/verify: passkey
//     sign-in (mirrors login's rate limit + IP rules); verify ISSUES
//     the admin_session cookie.
//  Everything else under auth/ (2fa/enroll, 2fa/confirm,
//  passkey/register/*, passkey/credentials, auth/session) requires a
//  live session in-route (requireSelfSession / validateSessionToken),
//  so it stays behind the edge check.
//
//  SMS_INGEST_PATH + POST + Authorization header — the Android SMS
//  forwarder app submits merchant bKash/Nagad SMS with a per-device
//  Bearer token (src/bd/devices.ts authenticateDeviceToken) and never
//  holds a browser session cookie. The route's own precedence rule is
//  "Authorization header present -> device-token auth ONLY (an
//  invalid/revoked token answers 401, no session fallback)", so the
//  edge mirrors it exactly: POST + Authorization present passes the
//  edge and the route validates the token. A cookie-less POST WITHOUT
//  an Authorization header would fall back to the route's session
//  guard and 401 there — the edge 401 is the identical outcome.
//  GET on the same path is staff-session-only in-route and stays
//  behind the edge check.
//
// Deliberately NOT excluded:
//  - reports/builder/schedules/run-due: its header comment mentions an
//    external cron, but the route itself requires a live admin session
//    (requireAdmin "reports.export") and there is no cron-secret path
//    anywhere in the codebase — a cookie-less cron would already 401
//    at the route today. In-repo callers are admin-page browser
//    fetches, which carry the cookie.
//  - system/health: session-guarded in-route (settings.view); its
//    DB-down probe mode triggers on the guard's 503, which requires
//    reaching the route WITH a cookie — unaffected by this gate.
//  - admin/webhooks/*: outbound-webhook MANAGEMENT (endpoints,
//    deliveries, api-keys CRUD), session-guarded in-route. There is no
//    inbound webhook receiver under the admin prefix — inbound
//    webhooks live under /api/v1/public/* (meta, inbox, sms DLR),
//    which this gate never touches. /api/internal/* (keep-warm) and
//    /api/v1/partner/* (API-key auth) are likewise outside the prefix.

export const ADMIN_API_PREFIX = "/api/v1/admin";

export const PUBLIC_ADMIN_API_PATHS: readonly string[] = [
  "/api/v1/admin/auth/login",
  "/api/v1/admin/auth/accept-invite",
  "/api/v1/admin/auth/verify-2fa",
  "/api/v1/admin/auth/passkey/login/options",
  "/api/v1/admin/auth/passkey/login/verify",
];

export const SMS_INGEST_PATH = "/api/v1/admin/bd/sms-ingest";

export interface AdminApiEdgeInput {
  pathname: string;
  method: string;
  hasSessionCookie: boolean;
  hasAuthorizationHeader: boolean;
}

export type AdminApiEdgeDecision = "pass" | "reject";

/** "reject" only for admin-API requests that carry neither a session
 *  cookie nor one of the enumerated non-session credentials above.
 *  Any path outside the admin API prefix passes (not this gate's
 *  concern), as does any request with the cookie present. */
export function decideAdminApiEdge(input: AdminApiEdgeInput): AdminApiEdgeDecision {
  const { pathname, method, hasSessionCookie, hasAuthorizationHeader } = input;
  if (pathname !== ADMIN_API_PREFIX && !pathname.startsWith(`${ADMIN_API_PREFIX}/`)) {
    return "pass";
  }
  if (PUBLIC_ADMIN_API_PATHS.includes(pathname)) return "pass";
  if (pathname === SMS_INGEST_PATH && method === "POST" && hasAuthorizationHeader) {
    return "pass";
  }
  return hasSessionCookie ? "pass" : "reject";
}
