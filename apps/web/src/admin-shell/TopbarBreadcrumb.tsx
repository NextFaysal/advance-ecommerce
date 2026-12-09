"use client";

/**
 * TopbarBreadcrumb — the admin top header breadcrumb (Admin › section).
 *
 * Client island inside the server Topbar, for the same reason
 * QuickCreateMenu is: the breadcrumb must track the CURRENT route.
 *
 * Bug fixed (Speed wave S4, live-verified on bice 2026-12-08): the
 * crumb used to be rendered by the server Topbar from the `pathname`
 * prop the admin layout reads once from the middleware `x-pathname`
 * header. Layouts are preserved across App Router soft navigations,
 * so after the sidebar links were converted from <a> to <Link>
 * (commit 0a9e00d7, 2026-12-08) the layout — and its pathname prop —
 * stopped re-rendering on navigation and the header crumb froze on
 * the first section visited (e.g. "Admin › Orders" on every page),
 * while per-page PageHeader breadcrumbs (rendered by each page)
 * stayed correct. Full-page reloads had masked this before.
 *
 * Fix: derive the active section from `usePathname()`, which updates
 * on every soft navigation. The section lookup is the exact one the
 * server render used — `activeNavItem` (longest-prefix match over
 * ADMIN_NAV) + `navItemLabel` — so labels and bn/en behaviour are
 * unchanged, and every nav section (dashboard, orders, products,
 * customers, inbox, call-center, reports, settings, …) is covered,
 * including nested sub-routes. `initialPathname` is only the
 * fallback for the (not expected) case where the hook returns null;
 * on the initial render the hook returns the same path the server
 * rendered, so the first paint is identical to before.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { navItemLabel } from "@/admin-nav/config";
import { pick, type Locale } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import { ShellIcon } from "./icons";
import { activeNavItem } from "./nav-utils";

export function TopbarBreadcrumb({
  locale,
  initialPathname,
}: {
  locale: Locale;
  /** Server-rendered pathname from the admin layout; fallback only. */
  initialPathname: string;
}) {
  const livePathname = usePathname();
  const pathname = livePathname ?? initialPathname;
  const s = pick(locale, ADMIN_STRINGS);
  const activeItem = activeNavItem(pathname);
  return (
    <nav aria-label={s.breadcrumb} className="hidden min-w-0 items-center gap-1.5 text-sm md:flex">
      <Link href="/admin" className="focus-ring shrink-0 rounded-sm font-medium text-text-muted transition duration-fast hover:text-brand-700 dark:hover:text-brand-300">
        {s.admin}
      </Link>
      <span aria-hidden="true" className="text-text-subtle">
        <ShellIcon name="ChevronRight" className="h-4 w-4" />
      </span>
      <span aria-current="page" className="truncate font-semibold text-text-main">
        {navItemLabel(activeItem, locale)}
      </span>
    </nav>
  );
}
