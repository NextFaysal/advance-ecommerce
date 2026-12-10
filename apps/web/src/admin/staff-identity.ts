"use client";

/**
 * Shared staff-session identity (perf, 2026-12-06) — ONE
 * module-level fetch of GET /api/v1/admin/auth/session per page
 * load, shared by the admin shell (src/admin-shell/ShellIdentity)
 * and the table prefs (src/admin/table-prefs). Both used to keep
 * their own module-level promise for the same endpoint, so the
 * browser fired the identical request twice on every admin page.
 *
 * The endpoint returns display-safe fields of the caller's OWN
 * session only. A failed/absent session resolves null — callers
 * fall back to their generic labels/defaults and never invent a
 * name or id.
 */

export interface StaffSessionUser {
  id?: string;
  name?: string;
  email?: string;
  role?: string | null;
  /** The caller's OWN permission keys (wave C) — UI gating only. */
  permissions?: string[];
}

let sessionPromise: Promise<StaffSessionUser | null> | null = null;

/** Fired after a self rename so the shell re-reads the identity. */
export const STAFF_IDENTITY_REFRESH_EVENT = "staff-identity-refresh";

/**
 * Drop the cached session fetch and tell listeners (ShellIdentity)
 * to re-read it — used after the signed-in member renames
 * themselves, so the shell shows the new name without a reload.
 */
export function refreshStaffSession(): void {
  sessionPromise = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(STAFF_IDENTITY_REFRESH_EVENT));
  }
}

export function fetchStaffSession(): Promise<StaffSessionUser | null> {
  if (!sessionPromise) {
    sessionPromise = fetch("/api/v1/admin/auth/session")
      .then(async (res) => {
        if (!res.ok) return null;
        const body = (await res.json().catch(() => null)) as
          | {
              data?: {
                user?: {
                  id?: unknown;
                  name?: unknown;
                  email?: unknown;
                  role?: unknown;
                  permissions?: unknown;
                };
              };
            }
          | null;
        const u = body?.data?.user;
        if (!u) return null;
        return {
          id: typeof u.id === "string" ? u.id : undefined,
          name: typeof u.name === "string" ? u.name : undefined,
          email: typeof u.email === "string" ? u.email : undefined,
          role: typeof u.role === "string" ? u.role : null,
          permissions: Array.isArray(u.permissions)
            ? u.permissions.filter((p): p is string => typeof p === "string")
            : undefined,
        };
      })
      .catch(() => null);
  }
  return sessionPromise;
}
