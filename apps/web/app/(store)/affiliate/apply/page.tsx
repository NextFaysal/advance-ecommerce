/**
 * /affiliate/apply — affiliate partner application (Phase 6).
 *
 * Gate: module.loyalty ON, else a real 404 exactly as if the route
 * did not exist (the /sell convention). Submissions land as
 * AffiliatePartner PENDING in the Admin → Loyalty → Affiliates
 * queue; approval + an admin-set PIN are what unlock the portal —
 * the copy says exactly that, no instant-link promise. Programme
 * terms (rate / window / minimum payout) come from live config.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatBdt } from "@/checkout/pricing";
import { getBusinessIdentity } from "@/identity/business-identity";
import { interpolate, pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import { loadProgrammeConfig } from "@/loyalty/config";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { AFFILIATE_STRINGS } from "../_strings";
import AffiliateApplyForm from "./apply-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  if (!(await isLoyaltyEnabled())) {
    return { title: "Not found", robots: { index: false, follow: false } };
  }
  const locale = await getRequestLocale();
  const s = pick(locale, AFFILIATE_STRINGS);
  return {
    title: s.applyTitle,
    description: s.applyIntro,
    alternates: { canonical: "/affiliate/apply" },
    robots: { index: false, follow: false },
  };
}

export default async function AffiliateApplyPage() {
  if (!(await isLoyaltyEnabled())) notFound();
  const locale = await getRequestLocale();
  const s = pick(locale, AFFILIATE_STRINGS);
  const [config, identity] = await Promise.all([
    loadProgrammeConfig().catch(() => null),
    getBusinessIdentity().catch(() => null),
  ]);
  const rate = config ? (config.affiliate.defaultCommissionBps / 100).toString() : "5";
  const steps = [
    { title: s.step1Title, body: s.step1Body },
    { title: s.step2Title, body: s.step2Body },
    { title: s.step3Title, body: s.step3Body },
  ];

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="font-display text-2xl font-bold text-text-main sm:text-3xl">
        {s.applyTitle}
        {identity?.storeName ? <span className="text-text-muted"> — {identity.storeName}</span> : null}
      </h1>
      <p className="mt-3 text-sm leading-7 text-text-muted">{s.applyIntro}</p>

      {config ? (
        <ul className="mt-4 space-y-1.5 rounded-2xl border border-border bg-card p-5 text-sm text-text-main shadow-card">
          <li>✓ {interpolate(s.rateLine, { rate })}</li>
          <li>✓ {interpolate(s.windowLine, { days: config.affiliate.windowDays })}</li>
          <li>
            ✓ {interpolate(s.minPayoutLine, { amount: formatBdt(config.affiliate.minPayoutPoisha) })}
          </li>
        </ul>
      ) : null}

      <ol className="mt-6 grid gap-4 sm:grid-cols-3">
        {steps.map((step) => (
          <li key={step.title} className="rounded-2xl border border-border bg-card p-5 shadow-card">
            <h2 className="font-display text-base font-bold text-text-main">{step.title}</h2>
            <p className="mt-2 text-sm leading-6 text-text-muted">{step.body}</p>
          </li>
        ))}
      </ol>

      <section className="mt-6 rounded-3xl border border-border bg-card p-6 shadow-card">
        <AffiliateApplyForm locale={locale} />
      </section>

      <p className="mt-6 text-sm text-text-muted">
        <Link
          href="/affiliate/login"
          className="inline-flex min-h-11 items-center font-medium text-brand-700 underline-offset-4 hover:underline dark:text-brand-300"
        >
          {s.alreadyPartnerLink}
        </Link>
      </p>
    </main>
  );
}
