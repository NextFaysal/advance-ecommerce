/**
 * /unsubscribe/[token] — public marketing opt-out (CRM W4).
 * No login: the unguessable token from the email/SMS footer is the
 * credential. Invalid tokens render a generic explanation with no
 * customer data. Store name is dynamic (Business Identity), language
 * follows the customer's stored locale, falling back to the request.
 */
import type { Metadata } from "next";
import { consentStateOf, customerByUnsubscribeToken } from "@/customers/consent";
import { displayStoreName } from "@/identity/types";
import { getPublicSettings } from "@/lib/settings";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { UNSUBSCRIBE_STRINGS } from "./strings";
import UnsubscribeForm from "./unsubscribe-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const s = pick(locale, UNSUBSCRIBE_STRINGS);
  return { title: s.title, robots: { index: false, follow: false } };
}

export default async function UnsubscribePage({
  params,
}: {
  params: { token: string };
}) {
  const customer = await customerByUnsubscribeToken(params.token).catch(() => null);
  const requestLocale = await getRequestLocale();
  const locale: Locale =
    customer?.locale === "en" || customer?.locale === "bn"
      ? customer.locale
      : requestLocale;
  const s = pick(locale, UNSUBSCRIBE_STRINGS);

  let rawStoreName = "";
  try {
    const settings = await getPublicSettings();
    rawStoreName = settings["general.store_name"] || "";
  } catch {
    // Dynamic-branding fallback below covers a settings read failure.
  }
  const storeName = displayStoreName(rawStoreName, locale);

  return (
    <main className="mx-auto w-full max-w-xl px-4 py-10 sm:py-14">
      <section className="rounded-2xl border border-border bg-card p-5 shadow-card sm:p-7">
        {customer ? (
          <>
            <h1 className="text-xl font-bold text-text-main">{s.title}</h1>
            <p className="mt-2 text-sm leading-6 text-text-muted">
              {interpolate(s.intro, { store: storeName })}
            </p>
            <div className="mt-4">
              <UnsubscribeForm
                token={params.token}
                initialConsent={consentStateOf(customer)}
                s={s}
              />
            </div>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-text-main">{s.invalidTitle}</h1>
            <p className="mt-2 text-sm leading-6 text-text-muted">{s.invalidText}</p>
            <a
              href="/"
              className="mt-5 inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2"
            >
              {s.backHome}
            </a>
          </>
        )}
      </section>
    </main>
  );
}
