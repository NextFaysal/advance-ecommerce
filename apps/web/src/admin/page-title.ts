import type { Metadata } from "next";
import { ADMIN_NAV, navItemLabel } from "@/admin-nav/config";
import { ADMIN_STRINGS } from "@/admin/strings";
import { pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";

/**
 * Per-page admin tab title (wave G3, 2026-12-29).
 *
 * Returns "<Page label> — অ্যাডমিন/Admin" in the visitor's locale,
 * reusing the sidebar nav's labelBn/labelEn so tab and menu always
 * agree. The admin layout's title template ("%s | <Store>") appends
 * the merchant store name exactly once, so the final tab reads
 * e.g. "অর্ডার — অ্যাডমিন | Kiron".
 *
 * Usage in a server page (or a passthrough layout.tsx for client
 * pages):  export const generateMetadata = () =>
 *            adminPageMetadata("/admin/orders");
 *
 * Unknown paths fall back to the bare admin label rather than
 * throwing — a missing nav entry must never break a page render.
 */
export async function adminPageMetadata(path: string): Promise<Metadata> {
  const locale = await getRequestLocale();
  const adminLabel = pick(locale, ADMIN_STRINGS).admin;
  const item = ADMIN_NAV.find((entry) => entry.path === path);
  if (!item) return { title: adminLabel };
  return { title: `${navItemLabel(item, locale)} — ${adminLabel}` };
}
