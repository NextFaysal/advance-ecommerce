/**
 * Theme identity — shared presentational pieces for the store's
 * business identity (logo, tagline-adjacent contact block, trade
 * licence, social links) consumed by every theme's header/footer
 * plus the Aurora shell (SiteHeader/SiteFooter).
 *
 * Identity VALUES are merchant settings passed down as props by the
 * storefront shell — nothing is hardcoded here, and every field is
 * optional: an empty/unset field renders nothing (no placeholders).
 * This module is client-safe (no hooks, no server imports) so both
 * the client shell and theme packages can render it; each theme
 * adapts colours through the className props so the pieces sit
 * correctly on light and dark footer/header surfaces alike.
 *
 * The social-link shape mirrors the platform identity contract
 * (`SocialLinks` in src/identity/types.ts); it is redeclared locally
 * as an all-optional structural type so themes never couple to the
 * settings layer — any object with these optional fields satisfies
 * it, including nulls from a settings reader.
 */
import type { CSSProperties } from "react";
import type { Locale } from "@/i18n/locale";

export interface ThemeSocialLinks {
  facebook?: string | null;
  instagram?: string | null;
  youtube?: string | null;
  tiktok?: string | null;
}

/** The footer identity fields every theme footer accepts. All
 *  optional; empty strings are treated as unset. */
export interface FooterIdentityProps {
  tagline?: string | null;
  whatsappNumber?: string | null;
  tradeLicence?: string | null;
  socialLinks?: ThemeSocialLinks | null;
}

function clean(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

/** Digits for a wa.me link: BD local forms (01…, 1…) gain the 880
 *  country code, an already-international number passes through.
 *  Returns "" when there aren't enough digits to dial. */
export function whatsappDigits(raw: string | null | undefined): string {
  let digits = clean(raw).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("880")) return digits.length >= 13 ? digits : "";
  if (digits.startsWith("0")) digits = `880${digits.slice(1)}`;
  else if (/^1[3-9]\d{8}$/.test(digits)) digits = `880${digits}`;
  return digits.length >= 11 ? digits : "";
}

/** tel: href — keeps a leading +, drops spaces/dashes/brackets. */
function telHref(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  return `tel:${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/** Social values may be a full URL, a bare domain/path, or just a
 *  handle — normalize all three to an https URL. */
function socialHref(network: keyof ThemeSocialLinks, raw: string): string {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(www\.)?[a-z0-9-]+\.[a-z]{2,}(\/|$)/i.test(value)) {
    return `https://${value}`;
  }
  const handle = value.replace(/^@/, "");
  switch (network) {
    case "facebook":
      return `https://www.facebook.com/${handle}`;
    case "instagram":
      return `https://www.instagram.com/${handle}`;
    case "youtube":
      return `https://www.youtube.com/@${handle}`;
    case "tiktok":
      return `https://www.tiktok.com/@${handle}`;
  }
}

/* ------------------------------------------------------------------ */
/* BrandLogo — real logo image, else monogram tile + brand name       */
/* ------------------------------------------------------------------ */

/**
 * The brand visual inside a header/footer home link. When the
 * merchant set a logo it renders in a FIXED-height, capped-width
 * box (object-contain) so the header never shifts or overflows at
 * 320px whatever the logo's aspect ratio; the brand name rides in
 * alt/aria rather than duplicating a wordmark logo as text. Without
 * a logo it renders the theme's existing monogram tile + name —
 * the caller passes those exact classes (and any inline style) so
 * each theme keeps its own tile design.
 *
 * `logoSurfaceClassName` puts the logo on a light chip — used on
 * dark/coloured header and footer surfaces (Neel, Circuit, Haat
 * header) where a logo drawn for a light background would vanish.
 */
export function BrandLogo({
  brandName,
  logoUrl,
  monogramClassName,
  monogramStyle,
  nameClassName,
  logoBoxClassName = "h-10 w-[104px] max-w-[28vw] sm:w-[150px] sm:max-w-[180px]",
  logoSurfaceClassName,
}: {
  brandName: string;
  logoUrl?: string | null;
  /** The theme's monogram-tile classes (fallback only). */
  monogramClassName: string;
  monogramStyle?: CSSProperties;
  /** The theme's brand-name text classes (fallback only). */
  nameClassName: string;
  /** Logo box sizing; defaults to a header-safe cap. */
  logoBoxClassName?: string;
  /** Optional chip behind the logo (dark surfaces). */
  logoSurfaceClassName?: string;
}) {
  const logo = clean(logoUrl);
  if (logo) {
    return (
      <span
        className={`flex min-w-0 shrink items-center ${logoBoxClassName} ${logoSurfaceClassName ?? ""}`}
      >
        {/* Merchant-supplied logo (Admin settings). Plain img, like
            BrandMark: logo hosts are arbitrary, so the next/image
            remote allowlist must not gate them. The fixed box
            reserves the space, so there is no layout shift. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logo}
          alt={brandName}
          className={`h-full w-full object-contain ${logoSurfaceClassName ? "object-center" : "object-left"}`}
        />
      </span>
    );
  }
  return (
    <>
      <span aria-hidden="true" className={monogramClassName} style={monogramStyle}>
        {brandName.charAt(0)}
      </span>
      <span className={nameClassName}>{brandName}</span>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* SocialLinksRow — icon links, only for networks that are set        */
/* ------------------------------------------------------------------ */

const SOCIAL_DEFS: ReadonlyArray<{
  key: keyof ThemeSocialLinks;
  label: string;
  path: React.ReactNode;
}> = [
  {
    key: "facebook",
    label: "Facebook",
    path: (
      <path
        fill="currentColor"
        stroke="none"
        d="M13.6 21v-6.9h2.3l.35-2.7h-2.65V9.7c0-.78.22-1.31 1.34-1.31h1.43V5.98c-.25-.03-1.1-.1-2.08-.1-2.06 0-3.47 1.26-3.47 3.56v1.96H8.5v2.7h2.32V21h2.78Z"
      />
    ),
  },
  {
    key: "instagram",
    label: "Instagram",
    path: (
      <>
        <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
        <circle cx="12" cy="12" r="3.8" />
        <circle cx="17.2" cy="6.8" r="0.6" fill="currentColor" stroke="none" />
      </>
    ),
  },
  {
    key: "youtube",
    label: "YouTube",
    path: (
      <>
        <rect x="2.8" y="5.5" width="18.4" height="13" rx="3.5" />
        <path fill="currentColor" stroke="none" d="m10.2 9.3 4.8 2.7-4.8 2.7Z" />
      </>
    ),
  },
  {
    key: "tiktok",
    label: "TikTok",
    path: (
      <path
        fill="currentColor"
        stroke="none"
        d="M16.7 3c.35 1.98 1.68 3.35 3.8 3.55v2.95c-1.45.02-2.8-.44-3.8-1.27v6.3c0 3.32-2.35 5.47-5.35 5.47A5.28 5.28 0 0 1 6 14.72c0-3.02 2.53-5.3 5.72-5.08v3.08c-1.42-.32-2.72.58-2.72 1.98 0 1.18.92 2.1 2.1 2.1 1.42 0 2.42-1.02 2.42-2.72V3h3.18Z"
      />
    ),
  },
];

export function SocialLinksRow({
  socialLinks,
  brandName,
  className = "",
  linkClassName = "border-border text-text-muted hover:text-primary",
}: {
  socialLinks?: ThemeSocialLinks | null;
  brandName?: string;
  className?: string;
  /** Border/text/hover colours for the icon buttons, per theme. */
  linkClassName?: string;
}) {
  const items = SOCIAL_DEFS.flatMap((def) => {
    const value = clean(socialLinks?.[def.key]);
    return value ? [{ ...def, href: socialHref(def.key, value) }] : [];
  });
  if (items.length === 0) return null;
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {items.map((item) => (
        <a
          key={item.key}
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={brandName ? `${brandName} — ${item.label}` : item.label}
          className={`flex h-11 w-11 items-center justify-center rounded-full border transition ${linkClassName}`}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {item.path}
          </svg>
        </a>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* FooterContact — address / phone / WhatsApp / email / licence       */
/* ------------------------------------------------------------------ */

const CONTACT_LABELS: Record<
  Locale,
  { whatsapp: string; tradeLicence: string; call: string; email: string; address: string }
> = {
  bn: {
    whatsapp: "WhatsApp",
    tradeLicence: "ট্রেড লাইসেন্স",
    call: "কল করুন",
    email: "ইমেইল করুন",
    address: "ঠিকানা",
  },
  en: {
    whatsapp: "WhatsApp",
    tradeLicence: "Trade Licence",
    call: "Call",
    email: "Email",
    address: "Address",
  },
};

function ContactIcon({ kind }: { kind: "pin" | "phone" | "chat" | "mail" | "licence" }) {
  const paths: Record<typeof kind, React.ReactNode> = {
    pin: (
      <>
        <path d="M12 21s-6.5-5.3-6.5-10.4a6.5 6.5 0 1 1 13 0C18.5 15.7 12 21 12 21Z" />
        <circle cx="12" cy="10.5" r="2.3" />
      </>
    ),
    phone: (
      <path d="M5.2 4h3.4l1.5 4.2-2.1 1.6a12.6 12.6 0 0 0 6.2 6.2l1.6-2.1L20 15.4v3.4a1.8 1.8 0 0 1-2 1.8C10.4 20 4 13.6 3.4 6a1.8 1.8 0 0 1 1.8-2Z" />
    ),
    chat: <path d="M21 11.8a8.6 8.6 0 0 1-12.6 7.6L3.5 21l1.7-4.7A8.6 8.6 0 1 1 21 11.8Z" />,
    mail: (
      <>
        <rect x="3" y="5.5" width="18" height="13" rx="2" />
        <path d="m3.5 7 8.5 6 8.5-6" />
      </>
    ),
    licence: (
      <>
        <rect x="4" y="3.5" width="16" height="17" rx="2" />
        <path d="M8 8.5h8M8 12.5h8M8 16.5h5" />
      </>
    ),
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="mt-0.5 shrink-0"
    >
      {paths[kind]}
    </svg>
  );
}

/**
 * The footer's identity contact block. Renders only the fields the
 * merchant actually set (address, phone, WhatsApp — falling back to
 * the support phone — email, trade licence, socials); with nothing
 * set it renders nothing at all. The tagline is NOT rendered here:
 * footers show it in place of their generic intro line.
 *
 * Contact rows keep a 44px touch height on phones (the platform
 * footer pattern relaxes to a compact row on lg). Long addresses
 * and emails wrap anywhere instead of overflowing the column.
 */
export function FooterContact({
  locale,
  brandName,
  supportPhone,
  supportEmail,
  storeAddress,
  whatsappNumber,
  tradeLicence,
  socialLinks,
  className = "",
  textClassName = "text-text-muted",
  linkClassName = "hover:text-primary",
  socialLinkClassName,
}: {
  locale: Locale;
  brandName?: string;
  supportPhone?: string | null;
  supportEmail?: string | null;
  storeAddress?: string | null;
  whatsappNumber?: string | null;
  tradeLicence?: string | null;
  socialLinks?: ThemeSocialLinks | null;
  className?: string;
  /** Base text colour for the block, per theme surface. */
  textClassName?: string;
  /** Hover colour for the contact links, per theme. */
  linkClassName?: string;
  /** Border/text/hover colours for social buttons, per theme. */
  socialLinkClassName?: string;
}) {
  const labels = CONTACT_LABELS[locale];
  const phone = clean(supportPhone);
  const email = clean(supportEmail);
  const address = clean(storeAddress);
  const licence = clean(tradeLicence);
  const whatsappRaw = clean(whatsappNumber) || phone;
  const waDigits = whatsappDigits(whatsappRaw);
  const hasSocials = SOCIAL_DEFS.some((def) => clean(socialLinks?.[def.key]));

  if (!phone && !email && !address && !licence && !waDigits && !hasSocials) {
    return null;
  }

  const rowClass = "flex min-h-[44px] items-center gap-2 lg:min-h-[30px]";
  const linkRowClass = `${rowClass} min-w-0 transition ${linkClassName}`;

  return (
    <div className={`text-sm leading-6 ${textClassName} ${className}`}>
      {address ? (
        <p className={rowClass}>
          <ContactIcon kind="pin" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            <span className="sr-only">{labels.address}: </span>
            {address}
          </span>
        </p>
      ) : null}
      {phone ? (
        <a href={telHref(phone)} aria-label={`${labels.call}: ${phone}`} className={linkRowClass}>
          <ContactIcon kind="phone" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{phone}</span>
        </a>
      ) : null}
      {waDigits ? (
        <a
          href={`https://wa.me/${waDigits}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${labels.whatsapp}: ${whatsappRaw}`}
          className={linkRowClass}
        >
          <ContactIcon kind="chat" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {labels.whatsapp}: {whatsappRaw}
          </span>
        </a>
      ) : null}
      {email ? (
        <a href={`mailto:${email}`} aria-label={`${labels.email}: ${email}`} className={linkRowClass}>
          <ContactIcon kind="mail" />
          <span className="min-w-0 break-all">{email}</span>
        </a>
      ) : null}
      {licence ? (
        <p className={rowClass}>
          <ContactIcon kind="licence" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {labels.tradeLicence}: {licence}
          </span>
        </p>
      ) : null}
      <SocialLinksRow
        socialLinks={socialLinks}
        brandName={brandName}
        className="mt-2"
        linkClassName={socialLinkClassName}
      />
    </div>
  );
}
