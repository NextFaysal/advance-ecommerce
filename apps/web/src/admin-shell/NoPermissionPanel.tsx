import type { Locale } from "@/i18n/locale";

/**
 * Shared "no permission" panel for admin pages (RBAC fix wave W1,
 * 2026-12-10 — audit finding C-1). Visual twin of the panel the
 * Media Library page introduced: a page whose data the viewer's
 * role may not see renders this INSTEAD of loading any data.
 * Generic wording names the missing permission so staff know
 * exactly what to ask an admin for.
 */
const STRINGS: Record<Locale, { title: string; body: (permission: string) => string }> = {
  bn: {
    title: "অনুমতি নেই",
    body: (permission) =>
      `এই পৃষ্ঠা দেখতে ${permission} অনুমতি লাগে। আপনার ভূমিকায় এই অনুমতি নেই — প্রয়োজনে অ্যাডমিনের সঙ্গে যোগাযোগ করুন।`,
  },
  en: {
    title: "No permission",
    body: (permission) =>
      `Viewing this page requires the ${permission} permission. Your role does not have it — contact an admin if you need access.`,
  },
};

export function NoPermissionPanel({
  permission,
  locale,
}: {
  permission: string;
  locale: Locale;
}) {
  const s = STRINGS[locale];
  return (
    <div
      role="alert"
      className="rounded-2xl border border-border/60 bg-card p-8 text-center shadow-xs"
    >
      <p className="text-4xl" aria-hidden="true">
        🔒
      </p>
      <h2 className="mt-3 text-lg font-bold text-text-main">{s.title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-text-muted">
        {s.body(permission)}
      </p>
    </div>
  );
}
