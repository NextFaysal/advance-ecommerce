"use client";

/** Vendor portal logout — POSTs the logout route (clears the cookie), then goes to the login page. */
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { VENDOR_STRINGS } from "./_strings";

export default function VendorLogoutButton() {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, VENDOR_STRINGS);
  async function onClick() {
    await fetch("/api/v1/public/vendor/logout", { method: "POST" }).catch(() => {});
    router.push("/vendor/login");
    router.refresh();
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-[44px] items-center rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-main transition hover:bg-brand-50 dark:hover:bg-brand-950"
    >
      {s.logout}
    </button>
  );
}
