"use client";

/**
 * Bazaar Footer (doc 24 wave T1 / doc 25 wave S4a) — ThemeFooterProps.
 *
 * White footer in the reference layout's shape: a five-column top
 * area — (1) brand + our own intro + the order-tracking shortcut,
 * (2) Information, (3) Shop By, (4) Support, (5) Consumer Policy —
 * then a bottom bar with the copyright line and the platform's
 * payment/courier brand-mark rows (src/components/brand-marks.tsx,
 * the same colour chips the Aurora footer renders — partner names,
 * not copied logo artwork).
 *
 * The link columns render the CMS footer menu (`footerMenu` prop,
 * falling back to DEFAULT_FOOTER_MENU exactly like SiteFooter).
 * The CMS shape is an arbitrary list of groups, while this layout
 * has four fixed named columns: groups are assigned by matching
 * their English heading against the column intents (shop /
 * information / support / policy keywords); unmatched groups fill
 * the remaining columns in order, and any links beyond four groups
 * append to the last column — every CMS link keeps its real href
 * and none is dropped. Column headings are the layout's own (the
 * reference structure), while the links themselves are the store's.
 *
 * Identity (logo, tagline, support phone/WhatsApp/email, address,
 * trade licence, social links) arrives as props from the per-client
 * settings via the shell — rendered in the brand column when set,
 * omitted when empty, never hardcoded in a theme.
 */
import { usePathname } from "next/navigation";
import { EnabledCourierMarks, EnabledPaymentMarks } from "@/components/enabled-brand-marks";
import { useLocale } from "@/i18n/LocaleProvider";
import { DeveloperCredit } from "@/storefront-shell/DeveloperCredit";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick, localePath, stripLocalePrefix } from "@/i18n/locale";
import { BAZAAR_STRINGS } from "./strings";
import {
  DEFAULT_FOOTER_MENU,
  type FooterMenuGroup,
  type FooterMenuLink,
} from "@/cms/site-content-types";
import type { ThemeFooterProps } from "../slots";
import { BrandLogo, FooterContact } from "../identity";

const COLUMN_DEFS: ReadonlyArray<{
  headingBn: string;
  headingEn: string;
  /** English-heading keywords that claim a CMS group for this column. */
  keywords: readonly string[];
}> = [
  { headingBn: "তথ্য", headingEn: "Information", keywords: ["information", "about", "company", "info"] },
  { headingBn: "কেনাকাটা", headingEn: "Shop By", keywords: ["shop", "store", "categor", "product"] },
  { headingBn: "সাপোর্ট", headingEn: "Support", keywords: ["support", "help", "customer", "service"] },
  { headingBn: "ভোক্তা নীতি", headingEn: "Consumer Policy", keywords: ["policy", "consumer", "terms", "privacy", "refund", "return"] },
];

interface FooterColumn {
  headingBn: string;
  headingEn: string;
  links: FooterMenuLink[];
}

/** Distribute CMS groups into the four fixed columns (see header). */
function distributeColumns(groups: ReadonlyArray<FooterMenuGroup>): FooterColumn[] {
  const columns: FooterColumn[] = COLUMN_DEFS.map((d) => ({
    headingBn: d.headingBn,
    headingEn: d.headingEn,
    links: [],
  }));
  const claimed = new Array<boolean>(columns.length).fill(false);
  const leftovers: FooterMenuGroup[] = [];

  for (const group of groups) {
    const heading = group.headingEn.toLowerCase();
    const idx = COLUMN_DEFS.findIndex(
      (d, i) => !claimed[i] && d.keywords.some((k) => heading.includes(k)),
    );
    if (idx >= 0) {
      claimed[idx] = true;
      columns[idx]!.links.push(...group.links);
    } else {
      leftovers.push(group);
    }
  }
  // Unmatched groups fill unclaimed columns in order; anything still
  // left appends to the final column so no CMS link is ever dropped.
  for (const group of leftovers) {
    const idx = claimed.indexOf(false);
    if (idx >= 0) {
      claimed[idx] = true;
      columns[idx]!.links.push(...group.links);
    } else {
      columns[columns.length - 1]!.links.push(...group.links);
    }
  }
  return columns;
}

export default function BazaarFooter({
  brandName: brandNameProp,
  logoUrl,
  supportPhone,
  supportEmail,
  storeAddress,
  tagline,
  whatsappNumber,
  tradeLicence,
  socialLinks,
  footerMenu,
  showDeveloperCredit,
}: ThemeFooterProps) {
  const { locale } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const brandName = brandNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, BAZAAR_STRINGS);
  const pathname = usePathname();
  const barePathname = pathname ? stripLocalePrefix(pathname) : null;
  // Bottom-nav spacer predicate — MUST stay identical to
  // showBottomNav in header.tsx: the fixed mobile tab bar shows
  // everywhere except PDP, checkout and /cart, and wherever it
  // shows, the spacer below reserves its exact height (56px +
  // safe-area inset) so it never covers footer content.
  const showBottomNavSpacer =
    barePathname !== null &&
    barePathname !== "/cart" &&
    barePathname !== "/checkout" &&
    !barePathname.startsWith("/checkout/") &&
    !barePathname.startsWith("/product/");
  const year = new Date().getFullYear();
  const groups: ReadonlyArray<FooterMenuGroup> =
    footerMenu && footerMenu.length > 0 ? footerMenu : DEFAULT_FOOTER_MENU;
  const columns = distributeColumns(groups);

  return (
    <>
    <footer className="border-t border-border bg-card">
      {/* Bundle A: tighter mobile rhythm — smaller section gaps and
          padding on phones (link rows keep their 44px touch height);
          desktop spacing is unchanged via the lg: variants. */}
      <div className="mx-auto max-w-[1440px] px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-8 sm:px-6 lg:pb-[max(3rem,env(safe-area-inset-bottom))] lg:pt-12">
        <div className="grid grid-cols-2 gap-x-6 gap-y-6 lg:grid-cols-[1.3fr_1fr_1fr_1fr_1fr] lg:gap-10">
          {/* Brand column — merchant logo/tagline/contact identity
              from settings when set, else our own intro copy. */}
          <div className="col-span-2 min-w-0 lg:col-span-1">
            <a href={localePath(locale, "/")} className="flex min-w-0 items-center gap-2" aria-label={brandName}>
              <BrandLogo
                brandName={brandName}
                logoUrl={logoUrl}
                monogramClassName="brand-gradient flex h-10 w-10 items-center justify-center rounded-md text-lg font-bold text-primary-foreground shadow-sm"
                nameClassName="text-base font-bold text-text-main min-w-0 break-words"
                logoBoxClassName="h-10 w-[160px] max-w-[60vw]"
              />
            </a>
            <p className="mt-2 max-w-xs break-words text-sm leading-6 text-text-muted lg:mt-3">
              {tagline?.trim() ? tagline : s.footerIntro}
            </p>
            <FooterContact
              locale={locale}
              brandName={brandName}
              supportPhone={supportPhone}
              supportEmail={supportEmail}
              storeAddress={storeAddress}
              whatsappNumber={whatsappNumber}
              tradeLicence={tradeLicence}
              socialLinks={socialLinks}
              className="mt-2"
              linkClassName="hover:text-primary"
              socialLinkClassName="border-border text-text-muted hover:border-primary-strong hover:text-primary-strong"
            />
            <div className="mt-3 flex flex-wrap gap-2 lg:mt-4">
              <a
                href="/track"
                className="inline-flex min-h-[44px] items-center rounded-md bg-secondary px-3.5 py-2 text-sm font-semibold text-secondary-foreground transition hover:opacity-90 lg:min-h-0"
              >
                {s.trackOrderButton}
              </a>
              <a
                href="/contact"
                className="inline-flex min-h-[44px] items-center rounded-md border border-border px-3.5 py-2 text-sm font-semibold text-text-main transition hover:bg-muted lg:min-h-0"
              >
                {s.contactButton}
              </a>
            </div>
          </div>

          {columns.map((col) => (
            <nav key={col.headingEn} className="min-w-0" aria-label={locale === "bn" ? col.headingBn : col.headingEn}>
              <p className="text-sm font-bold text-text-main">{locale === "bn" ? col.headingBn : col.headingEn}</p>
              <span aria-hidden="true" className="mt-2 block h-0.5 w-8 rounded-full bg-primary" />
              <ul className="mt-2 space-y-0 lg:mt-3.5 lg:space-y-2.5">
                {col.links.map((link) => (
                  <li key={link.id}>
                    <a
                      href={link.href}
                      className="flex min-h-[44px] items-center text-sm text-text-muted transition hover:text-primary-strong lg:min-h-0"
                    >
                      {locale === "bn" ? link.labelBn : link.labelEn || link.labelBn}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Payment + courier brand marks — same platform slot the
            Aurora footer renders. */}
        <div
          data-brand-marks-slot="payment-courier"
          className="mt-6 space-y-3 border-t border-border pt-4 lg:mt-10 lg:pt-6"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-text-muted">{s.paymentLabel}</span>
            <EnabledPaymentMarks locale={locale} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <EnabledCourierMarks
              locale={locale}
              label={
                <span className="text-xs font-medium text-text-muted">
                  {s.deliveryPartnerLabel}
                </span>
              }
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-border pt-4 text-center text-xs text-text-subtle sm:justify-start sm:text-left lg:mt-6 lg:pt-6">
          <span>
            {interpolate(s.copyrightLine, { year, brand: brandName })}
          </span>
          <DeveloperCredit locale={locale} show={showDeveloperCredit} className="hover:text-primary" />
          <a href="/contact" className="inline-flex min-h-[44px] items-center hover:text-primary lg:min-h-0">
            {s.contactHint}
          </a>
        </div>
      </div>
    </footer>
    {/* In-flow spacer for the header's fixed mobile bottom tab bar
        (see showBottomNavSpacer above): exactly the bar's height —
        56px tab row + the safe-area inset the bar pads itself with —
        rendered only on the routes where the bar shows, <lg only. */}
    {showBottomNavSpacer ? (
      <div aria-hidden="true" className="h-[calc(3.5rem+env(safe-area-inset-bottom))] lg:hidden" />
    ) : null}
    </>
  );
}
