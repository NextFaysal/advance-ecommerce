import type { Metadata } from "next";
import { pick } from "@/i18n/locale";
import { getStoreDefaultLocale } from "@/i18n/server";
import { STORE_STRINGS } from "../store-strings";

// Title-only segment layout: the page is a client component with no
// metadata export, so the tab title fell back to the bare store name.
export async function generateMetadata(): Promise<Metadata> {
  const s = pick(await getStoreDefaultLocale(), STORE_STRINGS);
  return {
    title: s.recentlyViewedMetaTitle,
    robots: { index: false, follow: false },
  };
}

export default function SegmentLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
