"use client";

/**
 * DeveloperCredit — footer bottom-bar credit (owner request
 * 2027-01-01): "Design & Development: Faysal Molla" linking to the
 * public /developers page (developer profile + API docs).
 *
 * Distinct from platform branding: the earlier rule removed
 * 'Powered by Advance Ecommerce' (store identity must never carry
 * the platform name); this is the owner's own developer credit,
 * shown by default; only the Developer account can switch it off
 * (`general.show_developer_credit`, default ON, feature_flags.activate
 * gate) — Admin/Owner get no off option.
 */
import { localePath, type Locale } from "@/i18n/locale";

export const DEVELOPER_NAME = "Faysal Molla";
export const DEVELOPER_WEBSITE = "https://faysalmolla.me/";

const LABEL: Record<Locale, string> = {
  bn: "ডিজাইন ও ডেভেলপমেন্ট",
  en: "Design & Development",
};

export function DeveloperCredit({
  locale,
  show = true,
  className = "hover:text-primary",
}: {
  locale: Locale;
  /** From `general.show_developer_credit`; undefined = show. */
  show?: boolean;
  className?: string;
}) {
  if (!show) return null;
  return (
    <span>
      {LABEL[locale]}:{" "}
      <a
        href={localePath(locale, "/developers")}
        className={`inline-flex min-h-[44px] items-center font-medium underline-offset-2 hover:underline lg:min-h-0 ${className}`}
      >
        {DEVELOPER_NAME}
      </a>
    </span>
  );
}
