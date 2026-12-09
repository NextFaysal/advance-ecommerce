"use client";

/**
 * SidebarNav — client island wrapping NavGroups for the desktop
 * Sidebar (Speed wave S5).
 *
 * Same frozen-layout defect the S4 TopbarBreadcrumb fixed for the
 * header crumb: the Sidebar is a server component fed the `pathname`
 * prop the admin layout reads once from the middleware `x-pathname`
 * header. Layouts are preserved across App Router soft navigations,
 * so that prop never updates after the first page and the active
 * highlight stayed on the first section (proven locally with a
 * Playwright soft-navigation run against the production build —
 * crumb updated via its island, sidebar highlight did not).
 *
 * Fix: derive the current path from `usePathname()` (updates on
 * every soft navigation) and hand it to the unchanged, presentational
 * NavGroups. `initialPathname` is only the null fallback; on the
 * initial render the hook returns the same path the server rendered,
 * so first paint is identical to before.
 */
import { usePathname } from "next/navigation";
import type { AdminNavGroup } from "@/admin-nav/config";
import type { Locale } from "@/i18n/locale";
import { NavGroups } from "./NavGroups";

export function SidebarNav({
  groups,
  initialPathname,
  locale,
  offFeatureFlags,
}: {
  groups: readonly AdminNavGroup[];
  /** Server-rendered pathname from the admin layout; fallback only. */
  initialPathname: string;
  locale: Locale;
  offFeatureFlags: readonly string[];
}) {
  const livePathname = usePathname();
  return (
    <NavGroups
      groups={groups}
      pathname={livePathname ?? initialPathname}
      locale={locale}
      offFeatureFlags={offFeatureFlags}
    />
  );
}
