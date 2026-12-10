/**
 * Page-level admin authorization (RBAC fix wave W1, 2026-12-10 —
 * audit finding C-1).
 *
 * Until this module existed, server-rendered admin pages had NO
 * server-side authorization: the middleware gate only checked that
 * an `admin_session` cookie was PRESENT (any value passed), the
 * admin layout validated nothing, and ~40 pages loaded business
 * data straight from the DB in server components — so a forged
 * cookie could read payslips, profit reports, cost prices and
 * more without any login, and any signed-in staff member could
 * open every page regardless of role.
 *
 * The model now (same pattern the Media Library page pioneered):
 *   1. app/admin/layout.tsx validates the session for real via
 *      getAdminSessionUser() and redirects to /admin/login when it
 *      is missing/invalid — a forged cookie never reaches a page.
 *   2. Each data-bearing page additionally calls
 *      checkPagePermission(<its nav permission>) BEFORE loading
 *      any data and renders <NoPermissionPanel /> when the role
 *      lacks it — the data loaders never run for a denied viewer.
 *
 * API routes keep their own guards (requireAdmin etc.); this
 * module is only for RSC page rendering.
 */
import { cookies } from "next/headers";
import { validateSessionToken, type SessionUser } from "@/lib/auth";
import { hasPermission, type PermissionKey } from "@/lib/rbac";

/**
 * The signed-in staff user for this request, or null when there is
 * no cookie, the token is unknown/revoked/expired, the user is
 * inactive/deleted, or validation itself failed (DB down — fail
 * closed, exactly like the API guards' 503 stance: no session, no
 * admin pages).
 */
export async function getAdminSessionUser(): Promise<SessionUser | null> {
  try {
    const token = cookies().get("admin_session")?.value;
    if (!token) return null;
    const session = await validateSessionToken(token);
    return session ? session.user : null;
  } catch {
    return null;
  }
}

export type PagePermissionResult =
  | { allowed: true; user: SessionUser }
  | { allowed: false; user: SessionUser | null };

/**
 * Gate a page on one permission (or on login alone when
 * `permission` is null — e.g. the dashboard, which is any-staff by
 * design). Callers MUST check `allowed` before running any data
 * loader and render <NoPermissionPanel /> on denial.
 */
export async function checkPagePermission(
  permission: PermissionKey | null,
): Promise<PagePermissionResult> {
  const user = await getAdminSessionUser();
  if (!user) return { allowed: false, user: null };
  if (permission !== null && !hasPermission(user.permissions, permission)) {
    return { allowed: false, user };
  }
  return { allowed: true, user };
}
