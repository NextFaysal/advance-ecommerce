/**
 * Checkout segment layout (SEO wave, 2026-12-06).
 *
 * The checkout page itself is one large client component with no
 * metadata export; this server layout exists only to pin the
 * segment's robots policy — checkout is a transactional, per-visitor
 * surface and must never be indexed. It renders no markup of its own
 * and changes nothing about the page's behaviour.
 */
import type { Metadata } from "next";
import { pick } from "@/i18n/locale";
import { getStoreDefaultLocale } from "@/i18n/server";
import { STORE_STRINGS } from "../store-strings";

export async function generateMetadata(): Promise<Metadata> {
  const s = pick(await getStoreDefaultLocale(), STORE_STRINGS);
  return {
    title: s.checkoutMetaTitle,
    robots: { index: false, follow: false },
  };
}

export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
