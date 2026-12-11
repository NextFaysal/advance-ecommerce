/**
 * BrandLockup — the merchant's logo + store name as one unit, for
 * the surfaces that used to hardcode the platform brand: the admin
 * sidebar / mobile drawer / topbar and the staff + portal login
 * brand panels.
 *
 * Identity VALUES arrive as props (server pages resolve them via
 * getBusinessIdentity, the admin login form receives them from its
 * server page) — nothing is hardcoded here. `storeName` is the RAW
 * configured name ("" when unset); the neutral localized fallback
 * and the monogram letter resolve through displayStoreName /
 * storeMonogram so a fresh install shows "আমার দোকান" / "My Store",
 * never the platform's name.
 *
 * Presentational only (no hooks), so server and client components
 * share it. Long store names truncate with the full name in the
 * title attribute — the lockup never pushes its container wider.
 */
import { displayStoreName, storeMonogram } from "./types";

/** The brand values a shell receives from its server layout. */
export interface ShellBrand {
  storeName: string;
  logoUrl: string;
}

export interface BrandLockupProps {
  /** Raw general.store_name ("" = not configured yet). */
  storeName: string;
  /** branding.logo_url ("" = monogram tile). */
  logoUrl?: string;
  locale: "bn" | "en";
  /** Optional line under the name (e.g. "Admin Console"). */
  subtitle?: string;
  /** Tile + name scale. */
  size?: "sm" | "md" | "lg";
  /** "card" = light/dark card surfaces; "gradient" = on the brand
   *  gradient login panel (white text, translucent tile). */
  tone?: "card" | "gradient";
  /** Hide the name/subtitle text (collapsed sidebar): tile only. */
  tileOnly?: boolean;
  className?: string;
  /** Extra classes for the name/subtitle wrapper (e.g. the sidebar's
   *  CSS-driven collapsed mode hides it without a re-render). */
  textClassName?: string;
}

const TILE_SIZE = {
  sm: "h-9 w-9 rounded-md text-sm",
  md: "h-10 w-10 rounded-md text-base",
  lg: "h-11 w-11 rounded-2xl text-xl",
} as const;

const NAME_SIZE = {
  sm: "text-[15px] leading-5",
  md: "text-[15px] leading-5",
  lg: "text-lg leading-6",
} as const;

export function BrandLockup({
  storeName,
  logoUrl = "",
  locale,
  subtitle,
  size = "md",
  tone = "card",
  tileOnly = false,
  className = "",
  textClassName = "",
}: BrandLockupProps) {
  const name = displayStoreName(storeName, locale);
  const logo = logoUrl.trim();
  const tileClass =
    tone === "gradient"
      ? "bg-white/20 text-white backdrop-blur"
      : "brand-gradient text-white";
  return (
    <span className={`flex min-w-0 items-center gap-3 ${className}`}>
      {logo ? (
        <span
          className={`flex shrink-0 items-center justify-center overflow-hidden bg-card ring-1 ring-border ${TILE_SIZE[size]}`}
        >
          {/* Merchant-supplied logo (Business Identity card). Plain
              img like BrandMark/BrandLogo: logo hosts are arbitrary,
              so the next/image remote allowlist must not gate them. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logo} alt="" className="h-full w-full object-contain p-0.5" />
        </span>
      ) : (
        <span
          aria-hidden="true"
          className={`flex shrink-0 select-none items-center justify-center font-bold ${tileClass} ${TILE_SIZE[size]}`}
        >
          {storeMonogram(name)}
        </span>
      )}
      {tileOnly ? null : (
        <span className={`min-w-0 ${textClassName}`}>
          <span
            title={name}
            className={`block truncate font-bold ${NAME_SIZE[size]} ${
              tone === "gradient" ? "text-white" : "text-text-main"
            }`}
          >
            {name}
          </span>
          {subtitle ? (
            <span
              className={`block truncate text-caption ${
                tone === "gradient" ? "text-white/80" : "text-text-muted"
              }`}
            >
              {subtitle}
            </span>
          ) : null}
        </span>
      )}
    </span>
  );
}
