"use client";

/** Affiliate portal logout (Phase 6) — POSTs the logout route (clears the cookie), then goes to the login page. */
import { useRouter } from "next/navigation";
import { pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS } from "./_strings";

export default function AffiliateLogoutButton({ locale }: { locale: Locale }) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const router = useRouter();
  async function onClick() {
    await fetch("/api/v1/public/affiliate/logout", { method: "POST" }).catch(() => {});
    router.push("/affiliate/login");
    router.refresh();
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-medium text-text-main transition hover:bg-brand-50 dark:hover:bg-brand-500/10"
    >
      {s.logout}
    </button>
  );
}
