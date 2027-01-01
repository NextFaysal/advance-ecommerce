"use client";

/**
 * Neel Footer (doc 27 T-E) — ThemeFooterProps.
 *
 * A deep-blue footer: a five-column top area — (1) brand + our own
 * intro + the order-tracking shortcut, (2) Information, (3) Shop
 * By, (4) Support, (5) Consumer Policy — then a bottom bar with the
 * copyright line and the platform's payment/courier brand-mark
 * rows (src/components/brand-marks.tsx, the same colour chips the
 * other packages' footers render — partner names, not copied logo
 * artwork).
 *
 * The link columns render the CMS footer menu (`footerMenu` prop,
 * falling back to DEFAULT_FOOTER_MENU exactly like SiteFooter).
 * The CMS shape is an arbitrary list of groups, while this layout
 * has four fixed named columns: groups are assigned by matching
 * their English heading against the column intents (shop /
 * information / support / policy keywords); unmatched groups fill
 * the remaining columns in order, and any links beyond four groups
 * append to the last column — every CMS link keeps its real href
 * and none is dropped.
 *
 * Identity (logo, tagline, support phone/WhatsApp/email, address,
 * trade licence, social links) arrives as props from the per-client
 * settings via the shell — rendered in the brand column when set,
 * omitted when empty, never hardcoded in a theme.
 */
import { EnabledCourierMarks, EnabledPaymentMarks } from "@/components/enabled-brand-marks";
import {
  DEFAULT_FOOTER_MENU,
  type FooterMenuGroup,
  type FooterMenuLink,
} from "@/cms/site-content-types";
import { useLocale } from "@/i18n/LocaleProvider";
import { DeveloperCredit } from "@/storefront-shell/DeveloperCredit";
import { displayStoreName } from "@/identity/types";
import { pick, localePath } from "@/i18n/locale";
import { NEEL_STRINGS, type NeelStrings } from "./strings";
import { NEEL_COLORS } from "./tokens";
import type { ThemeFooterProps } from "../slots";
import { BrandLogo, FooterContact } from "../identity";

const COLUMN_DEFS: ReadonlyArray<{
  /** Dictionary key for this column's heading (both locales). */
  headingKey: keyof NeelStrings;
  /** English-heading keywords that claim a CMS group for this column. */
  keywords: readonly string[];
}> = [
  { headingKey: "footerColInformation", keywords: ["information", "about", "company", "info"] },
  { headingKey: "footerColShopBy", keywords: ["shop", "store", "categor", "product"] },
  { headingKey: "footerColSupport", keywords: ["support", "help", "customer", "service"] },
  { headingKey: "footerColPolicy", keywords: ["policy", "consumer", "terms", "privacy", "refund", "return"] },
];

interface FooterColumn {
  headingKey: keyof NeelStrings;
  links: FooterMenuLink[];
}

/** Distribute CMS groups into the four fixed columns (see header). */
function distributeColumns(groups: ReadonlyArray<FooterMenuGroup>): FooterColumn[] {
  const columns: FooterColumn[] = COLUMN_DEFS.map((d) => ({
    headingKey: d.headingKey,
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

export default function NeelFooter({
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
  const s = pick(locale, NEEL_STRINGS);
  const year = new Date().getFullYear();
  const groups: ReadonlyArray<FooterMenuGroup> =
    footerMenu && footerMenu.length > 0 ? footerMenu : DEFAULT_FOOTER_MENU;
  const columns = distributeColumns(groups);

  return (
    <footer className="text-white" style={{ backgroundColor: NEEL_COLORS.deepBlue }}>
      <div className="mx-auto max-w-[1440px] px-4 pb-[max(3rem,env(safe-area-inset-bottom))] pt-12 sm:px-6">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 lg:grid-cols-[1.3fr_1fr_1fr_1fr_1fr] lg:gap-10">
          {/* Brand column — merchant logo/tagline/contact identity
              from settings when set, else our own intro copy. */}
          <div className="col-span-2 min-w-0 lg:col-span-1">
            <a href={localePath(locale, "/")} className="flex min-w-0 items-center gap-2" aria-label={brandName}>
              <BrandLogo
                brandName={brandName}
                logoUrl={logoUrl}
                monogramClassName="flex h-10 w-10 items-center justify-center rounded-md bg-white/15 text-lg font-bold text-white ring-1 ring-white/30"
                nameClassName="text-base font-bold text-white min-w-0 break-words"
                logoBoxClassName="h-10 w-[160px] max-w-[60vw]"
                logoSurfaceClassName="rounded-md bg-white px-2 py-1"
              />
            </a>
            <p className="mt-3 max-w-xs break-words text-sm leading-6 text-white/75">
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
              textClassName="text-white/75"
              linkClassName="hover:text-white"
              socialLinkClassName="border-white/30 text-white/80 hover:border-white hover:text-white"
            />
            <div className="mt-4 flex flex-wrap gap-2">
              <a
                href="/track"
                className="inline-flex min-h-[44px] items-center rounded-md bg-white px-3.5 py-2 text-sm font-semibold text-primary transition hover:opacity-90 lg:min-h-0"
              >
                {s.footerTrackOrder}
              </a>
              <a
                href="/contact"
                className="inline-flex min-h-[44px] items-center rounded-md border border-white/40 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-white/10 lg:min-h-0"
              >
                {s.footerContact}
              </a>
            </div>
          </div>

          {columns.map((col) => (
            <nav key={col.headingKey} className="min-w-0" aria-label={s[col.headingKey]}>
              <p className="text-sm font-bold text-white">{s[col.headingKey]}</p>
              <span aria-hidden="true" className="mt-2 block h-0.5 w-8 rounded-full bg-accent" />
              <ul className="mt-3.5 space-y-2.5">
                {col.links.map((link) => (
                  <li key={link.id}>
                    <a
                      href={link.href}
                      className="flex min-h-[44px] items-center text-sm text-white/75 transition hover:text-white lg:min-h-0"
                    >
                      {locale === "bn" ? link.labelBn : link.labelEn}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Payment + courier brand marks — same platform slot the
            other packages' footers render. */}
        <div
          data-brand-marks-slot="payment-courier"
          className="mt-10 space-y-3 border-t border-white/15 pt-6"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-white/70">{s.paymentLabel}</span>
            <EnabledPaymentMarks locale={locale} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-white/70">{s.deliveryPartnerLabel}</span>
            <EnabledCourierMarks locale={locale} />
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-white/15 pt-6 text-center text-xs text-white/60 sm:justify-start sm:text-left">
          <span>
            © {year} {brandName} — {s.rightsReserved}
          </span>
          <DeveloperCredit locale={locale} show={showDeveloperCredit} className="hover:text-white" />
          <a href="/contact" className="inline-flex min-h-[44px] items-center hover:text-white lg:min-h-0">
            {s.contactPrompt}
          </a>
        </div>
      </div>
    </footer>
  );
}
