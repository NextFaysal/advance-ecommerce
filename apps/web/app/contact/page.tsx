/**
 * /contact — Contact Us.
 * Identity (store name, phone, WhatsApp, email, address, trade
 * licence) is read live from Settings (general.* keys) — unset
 * fields are hidden entirely, placeholder text is never shown.
 * The form POSTs to /api/v1/public/contact; submissions land in the
 * support inbox. Locale resolves per request (visitor cookie →
 * store default).
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import ContactForm from "./ContactForm";
import { CONTACT_CONTENT } from "@/legal/content";
import { readStoreIdentity, telHref, whatsappHref } from "@/legal/identity";
import { getRequestLocale } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const content = CONTACT_CONTENT[locale];
  return {
    title: content.title, // root template appends "| <store name>"
    description: content.description,
  };
}

export default async function ContactPage() {
  const locale = await getRequestLocale();
  const content = CONTACT_CONTENT[locale];
  const identity = await readStoreIdentity();
  const linkCls =
    "focus-ring inline-flex min-h-[44px] items-center rounded-lg font-semibold text-brand-700 underline-offset-2 transition hover:underline sm:min-h-0";

  const rows: Array<{ label: string; value: ReactNode }> = [];
  if (identity.phone) {
    rows.push({
      label: content.phoneLabel,
      value: (
        <a href={telHref(identity.phone)} className={linkCls}>
          {identity.phone}
        </a>
      ),
    });
  }
  if (identity.whatsapp) {
    rows.push({
      label: content.whatsappLabel,
      value: (
        <a href={whatsappHref(identity.whatsapp)} target="_blank" rel="noopener noreferrer" className={linkCls}>
          {identity.whatsapp}
        </a>
      ),
    });
  }
  if (identity.email) {
    rows.push({
      label: content.emailLabel,
      value: (
        <a href={`mailto:${identity.email}`} className={linkCls}>
          {identity.email}
        </a>
      ),
    });
  }
  if (identity.address) rows.push({ label: content.addressLabel, value: identity.address });
  if (identity.tradeLicence) {
    rows.push({ label: content.tradeLicenceLabel, value: identity.tradeLicence });
  }

  return (
    <main className="mx-auto w-full max-w-md px-4 py-8 sm:py-12">
      <h1 className="font-display text-3xl font-extrabold leading-snug text-text-main">
        {content.title}
      </h1>
      <p className="mt-2 text-sm leading-[1.9] text-text-muted">{content.intro}</p>

      {identity.storeName || rows.length > 0 ? (
        <div className="mt-6 rounded-2xl border border-border bg-card p-5 text-sm shadow-card">
          {identity.storeName ? (
            <p className="font-display text-base font-bold text-text-main">{identity.storeName}</p>
          ) : null}
          {rows.length > 0 ? (
            <dl className={`${identity.storeName ? "mt-3 " : ""}space-y-3`}>
              {rows.map((row) => (
                <div key={row.label}>
                  <dt className="font-medium text-text-subtle">{row.label}</dt>
                  <dd className="mt-0.5 text-text-main">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}

      <h2 className="font-display mt-8 text-lg font-bold text-text-main">{content.formTitle}</h2>
      <ContactForm />
    </main>
  );
}
