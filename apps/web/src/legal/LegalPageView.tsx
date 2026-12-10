/**
 * Shared renderer for legal/info pages.
 *
 * Two modes:
 *  - published: the merchant's own text from the reserved CmsPage
 *    row (Admin → Content → Legal Pages), rendered through
 *    renderDescriptionHtml — the same escaping markdown-subset
 *    renderer /pages/[slug] and the blog use, so raw HTML in a body
 *    can never reach the page. No DRAFT badge; a "last updated"
 *    line shows the row's update date.
 *  - template: the built-in DRAFT text from ./content with the
 *    DRAFT badge and a section TOC on long pages.
 *
 * Both modes end with the store identity block (name, phone,
 * WhatsApp, email, address, trade licence) read from Settings —
 * unset fields are hidden, never placeholder text; with nothing
 * set, no block renders at all.
 * Server component, no client JS.
 */
import type { ReactNode } from "react";
import type { LegalPageContent } from "./content";
import type { Locale } from "@/i18n/locale";
import { renderDescriptionHtml } from "@/catalog/description";
import {
  hasAnyIdentity,
  telHref,
  whatsappHref,
  type StoreIdentity,
} from "./identity";
import type { PublishedLegalPage } from "./storefront";

/** Pages with at least this many sections get a table of contents. */
const TOC_MIN_SECTIONS = 3;

const LABELS = {
  bn: {
    contents: "সূচিপত্র",
    lastUpdated: "সর্বশেষ হালনাগাদ",
    phone: "ফোন",
    whatsapp: "হোয়াটসঅ্যাপ",
    email: "ইমেইল",
    address: "ঠিকানা",
    tradeLicence: "ট্রেড লাইসেন্স নং",
  },
  en: {
    contents: "Contents",
    lastUpdated: "Last updated",
    phone: "Phone",
    whatsapp: "WhatsApp",
    email: "Email",
    address: "Address",
    tradeLicence: "Trade licence no.",
  },
} as const;

function formatDate(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    timeZone: "Asia/Dhaka",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

function IdentityBlock({ identity, locale }: { identity: StoreIdentity; locale: Locale }) {
  if (!hasAnyIdentity(identity)) return null;
  const s = LABELS[locale];
  const linkCls =
    "focus-ring inline-flex min-h-[44px] items-center rounded-lg font-semibold text-brand-700 underline-offset-2 transition hover:underline sm:min-h-0";
  const rows: Array<{ label: string; value: ReactNode }> = [];
  if (identity.phone) {
    rows.push({
      label: s.phone,
      value: (
        <a href={telHref(identity.phone)} className={linkCls}>
          {identity.phone}
        </a>
      ),
    });
  }
  if (identity.whatsapp) {
    rows.push({
      label: s.whatsapp,
      value: (
        <a href={whatsappHref(identity.whatsapp)} target="_blank" rel="noopener noreferrer" className={linkCls}>
          {identity.whatsapp}
        </a>
      ),
    });
  }
  if (identity.email) {
    rows.push({
      label: s.email,
      value: (
        <a href={`mailto:${identity.email}`} className={linkCls}>
          {identity.email}
        </a>
      ),
    });
  }
  if (identity.address) rows.push({ label: s.address, value: identity.address });
  if (identity.tradeLicence) rows.push({ label: s.tradeLicence, value: identity.tradeLicence });

  return (
    <footer className="mt-12 rounded-2xl border border-border bg-card p-5 shadow-card">
      {identity.storeName ? (
        <p className="font-display text-base font-bold text-text-main">{identity.storeName}</p>
      ) : null}
      {rows.length > 0 ? (
        <dl className={`${identity.storeName ? "mt-3 " : ""}space-y-2 text-sm`}>
          {rows.map((row) => (
            <div key={row.label} className="flex flex-wrap gap-x-2">
              <dt className="font-medium text-text-subtle">{row.label}:</dt>
              <dd className="text-text-main">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </footer>
  );
}

export default function LegalPageView({
  content,
  locale,
  published,
  identity,
}: {
  /** Built-in DRAFT template for this route/locale. */
  content: LegalPageContent;
  locale: Locale;
  /** Merchant-published page, when one is live. */
  published: PublishedLegalPage | null;
  identity: StoreIdentity;
}) {
  const s = LABELS[locale];

  if (published) {
    const updated = published.updatedAt ? formatDate(published.updatedAt, locale) : "";
    return (
      <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
        <h1 className="font-display text-3xl font-extrabold leading-snug text-text-main">
          {published.title}
        </h1>
        {updated ? (
          <p className="mt-3 text-xs font-medium text-text-subtle">
            {s.lastUpdated}: {updated}
          </p>
        ) : null}
        <div
          className="mt-8 max-w-none break-words text-[15px] leading-8 text-text-muted [overflow-wrap:anywhere] [&_a]:text-brand-700 [&_a]:underline [&_h2]:mb-2 [&_h2]:mt-8 [&_h2]:font-display [&_h2]:text-lg [&_h2]:font-bold [&_h2]:leading-relaxed [&_h2]:text-text-main [&_h3]:mb-1.5 [&_h3]:mt-6 [&_h3]:font-display [&_h3]:text-base [&_h3]:font-bold [&_h3]:text-text-main [&_h4]:mb-1 [&_h4]:mt-4 [&_h4]:font-semibold [&_h4]:text-text-main [&_li]:ml-5 [&_p]:mb-3.5 [&_strong]:text-text-main [&_ul]:mb-3.5 [&_ul]:list-disc"
          dangerouslySetInnerHTML={{ __html: renderDescriptionHtml(published.body) }}
        />
        <IdentityBlock identity={identity} locale={locale} />
      </main>
    );
  }

  const showToc = content.sections.length >= TOC_MIN_SECTIONS;
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <h1 className="font-display text-3xl font-extrabold leading-snug text-text-main">
        {content.title}
      </h1>
      <p className="mt-3 rounded-2xl bg-warning-soft px-4 py-2.5 text-xs font-medium leading-5 text-warning-solid">
        {locale === "bn"
          ? `DRAFT — খসড়া: সর্বশেষ হালনাগাদ (খসড়া): ${content.lastUpdatedDraft}। লাইভ হওয়ার আগে মালিককে এই লেখা যাচাই করে নিতে হবে।`
          : `DRAFT — Last updated (draft): ${content.lastUpdatedDraft} — the owner must review this text before going live.`}
      </p>

      {showToc ? (
        <nav
          aria-label={s.contents}
          className="mt-8 rounded-2xl border border-border bg-card p-5 shadow-card print:hidden"
        >
          <p className="text-xs font-semibold uppercase tracking-wider text-text-subtle">
            {s.contents}
          </p>
          <ol className="mt-3 space-y-1">
            {content.sections.map((section, index) => (
              <li key={section.heading}>
                <a
                  href={`#section-${index + 1}`}
                  className="focus-ring flex min-h-[44px] items-center gap-2.5 rounded-lg px-2 text-sm font-medium text-text-main transition hover:bg-surface-2 hover:text-brand-700 sm:min-h-0 sm:py-1.5"
                >
                  <span aria-hidden="true" className="text-xs font-semibold text-text-subtle">
                    {index + 1}.
                  </span>
                  {section.heading}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      <div className="mt-8 space-y-8">
        {content.sections.map((section, index) => (
          <section key={section.heading} id={`section-${index + 1}`} className="scroll-mt-24">
            <h2 className="font-display text-lg font-bold leading-relaxed text-text-main">
              {section.heading}
            </h2>
            {section.paragraphs.map((paragraph, pIndex) => (
              <p
                key={pIndex}
                className="mt-2.5 text-sm leading-[1.9] text-text-muted"
              >
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </div>

      <IdentityBlock identity={identity} locale={locale} />
    </main>
  );
}
