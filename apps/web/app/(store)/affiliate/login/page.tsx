/**
 * /affiliate/login — affiliate portal sign-in (Phase 6).
 *
 * Phone + admin-set portal PIN (reseller pattern; no OTP fallback).
 * NOT flag-gated: while module.loyalty is OFF a partner must still
 * reach existing balances/payouts, so the login stays up and only
 * the "apply" link hides. Already-signed-in partners go straight
 * to /affiliate.
 */
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import {
  AFFILIATE_SESSION_COOKIE,
  verifyAffiliateSessionToken,
} from "@/loyalty/affiliate-portal-auth";
import { AFFILIATE_STRINGS } from "../_strings";
import AffiliateLoginForm from "./login-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return {
    title: pick(locale, AFFILIATE_STRINGS).loginTitle,
    robots: { index: false, follow: false },
  };
}

export default async function AffiliateLoginPage() {
  const store = await cookies();
  if (await verifyAffiliateSessionToken(store.get(AFFILIATE_SESSION_COOKIE)?.value)) {
    redirect("/affiliate");
  }
  const locale = await getRequestLocale();
  const s = pick(locale, AFFILIATE_STRINGS);
  const flagOn = await isLoyaltyEnabled();

  return (
    <main className="mx-auto flex max-w-md flex-col px-4 py-12">
      <div className="rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8">
        <h1 className="font-display text-2xl font-bold text-text-main">{s.loginTitle}</h1>
        <p className="mt-2 text-sm leading-7 text-text-muted">{s.loginIntro}</p>
        <AffiliateLoginForm locale={locale} />
      </div>
      {flagOn ? (
        <p className="mt-4 text-center text-sm text-text-muted">
          <Link
            href="/affiliate/apply"
            className="inline-flex min-h-11 items-center font-medium text-brand-700 underline-offset-4 hover:underline dark:text-brand-300"
          >
            {s.applyLink}
          </Link>
        </p>
      ) : null}
    </main>
  );
}
