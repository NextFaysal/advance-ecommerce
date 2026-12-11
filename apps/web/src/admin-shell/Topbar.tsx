import Link from "next/link";
import { CommandPaletteTrigger } from "@/admin/command-palette-trigger";
import { QuickCreateMenu } from "./QuickCreateMenu";
import { pick, type Locale } from "@/i18n/locale";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { ADMIN_STRINGS } from "@/admin/strings";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { ShellIdentity } from "./ShellIdentity";
import type { ShellBrand } from "@/identity/BrandLockup";
import { displayStoreName } from "@/identity/types";
import { TopbarBreadcrumb } from "./TopbarBreadcrumb";

/**
 * Topbar — sticky glass admin header (doc 31, D2; Aurora Pro).
 *
 * Server component. Contents (all preserved from the pre-D2 layout,
 * plus the theme toggle the D2 brief adds): mobile brand, breadcrumb
 * (Admin › active section, rendered by the TopbarBreadcrumb client
 * island so it tracks soft navigations — Speed wave S4), the ⌘K
 * command-palette trigger, the "+ New"
 * quick-create menu, ThemeToggle, LanguageSwitcher and the admin
 * avatar. An environment chip is deliberately skipped: the sidebar
 * store card already carries the Live status, and a second chip would
 * need data the shell does not have.
 *
 * Doc 35 wave 1: the "+ New" button was dead (no menu, no action) and
 * is now the QuickCreateMenu client island. The notifications bell was
 * also dead — no badge, no panel — and is REMOVED rather than wired:
 * the only unread source is the inbox, whose sole existing helper
 * (loadInbox in src/inbox/store.ts) loads every conversation and every
 * message, far too heavy for a shell that renders on every admin page
 * and deliberately carries no badge queries. No count is faked; the
 * bell can return when a cheap unread-count query exists.
 *
 * Doc 35 wave 3: the avatar is no longer a hardcoded gradient "N" —
 * ShellIdentity renders the real signed-in staff member's initials
 * from their own session. Brand exception (recorded): the only
 * brand-gradient left in this header is the QuickCreateMenu "+ New"
 * button, a primary CTA — the gradient is reserved for hero, primary
 * CTAs and logo marks, nowhere else.
 */
export function Topbar({
  pathname,
  locale,
  brand,
  showQuickPos = false,
}: {
  pathname: string;
  locale: Locale;
  /** Merchant identity from the admin layout (mobile brand text). */
  brand: ShellBrand;
  /** Resolved in app/admin/layout.tsx: the QuickCreateMenu POS item is
   *  shown only when module.pos is ON or the viewer is the Developer. */
  showQuickPos?: boolean;
}) {
  const s = pick(locale, ADMIN_STRINGS);
  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-3 border-b border-border/70 bg-card/80 px-4 shadow-xs backdrop-blur-xl sm:px-6">
      <span className="min-w-0 truncate font-bold text-brand-700 dark:text-brand-300 md:hidden">{displayStoreName(brand.storeName, locale)}</span>
      {/* Breadcrumb — client island (TopbarBreadcrumb): it derives the
          section from usePathname(), because this server component's
          `pathname` prop is frozen by the preserved layout on soft
          navigations (Speed wave S4 fix). The prop is passed through
          only as the island's initial/fallback path. */}
      <TopbarBreadcrumb locale={locale} initialPathname={pathname} />
      <div className="relative ml-auto hidden w-full max-w-sm lg:block">
        <CommandPaletteTrigger />
      </div>
      <span className="ml-auto flex items-center gap-1.5 lg:ml-0">
        <QuickCreateMenu showPos={showQuickPos} />
        <ThemeToggle />
        <LanguageSwitcher />
        {/* Avatar = entry point to the self-service profile page
            (own display-name edit) — there is no user menu in this
            shell, so the avatar itself is the link (44px target). */}
        <Link
          href="/admin/profile"
          aria-label={s.myProfile}
          title={s.myProfile}
          className="ml-1 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          <ShellIdentity
            variant="avatar"
            fallbackName={s.admin}
            fallbackDetail={s.sessionActive}
            avatarLabel={s.adminAvatar}
          />
        </Link>
      </span>
    </header>
  );
}
