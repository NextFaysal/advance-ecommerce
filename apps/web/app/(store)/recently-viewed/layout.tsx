import type { Metadata } from "next";
import { pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import { STORE_STRINGS } from "../store-strings";

// Title-only segment layout: the page is a client component with no
// metadata export, so the tab title fell back to the bare store name.
// Wave C (2026-12-28): title follows the visitor's locale
// (getRequestLocale: ae-locale cookie -> store default, the /track
// precedent) instead of the store default alone — English mode kept
// a Bangla tab title. cookies() makes this segment dynamic; it is a
// per-visitor noindex surface, so nothing cacheable is lost.
export async function generateMetadata(): Promise<Metadata> {
  const s = pick(await getRequestLocale(), STORE_STRINGS);
  return {
    title: s.recentlyViewedMetaTitle,
    robots: { index: false, follow: false },
  };
}

export default function SegmentLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
