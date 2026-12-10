/**
 * One legal route's server render — shared by /privacy, /terms,
 * /about, /refund-policy and /shipping-policy so every route
 * resolves locale, published-vs-template and store identity the
 * same way. Locale per request (visitor cookie → store default).
 */
import { getRequestLocale } from "@/i18n/server";
import LegalPageView from "./LegalPageView";
import { readStoreIdentity } from "./identity";
import { LEGAL_PAGES, legalPageByKey, type LegalPageKey } from "./pages";
import { resolvePublishedLegalPage } from "./storefront";

export default async function LegalRoute({ pageKey }: { pageKey: LegalPageKey }) {
  const def = legalPageByKey(pageKey) ?? LEGAL_PAGES[0];
  const locale = await getRequestLocale();
  const [published, identity] = await Promise.all([
    resolvePublishedLegalPage(def, locale),
    readStoreIdentity(),
  ]);
  return (
    <LegalPageView
      content={def.template[locale]}
      locale={locale}
      published={published}
      identity={identity}
    />
  );
}
