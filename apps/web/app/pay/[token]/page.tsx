/**
 * /pay/[token] — public payment link page. Agent 19 (E1 follow-up).
 *
 * Server component: resolves the link server-side by token-hash lookup
 * (resolvePayLink). The token/hash never render into the page. States:
 * active (amount + pay form — real gateway checkout when a method is
 * live-configured, otherwise the plainly-labelled sandbox simulation;
 * the banner under the brand block says which, wave 2C), paid, expired,
 * cancelled, not found.
 * Bangla-first, mobile-first. noindex — a payment link is not a search page.
 *
 * Data is the DB-backed payment_links store (DB swap 2026-10-24); the
 * store behind resolvePayLink changed, this page only gained awaits.
 *
 * OD7 (doc 19 §3-S7) trust redesign — presentation only: brand block
 * (store name from the SAME public settings source the print centre
 * and storefront read — getPublicSettings()["general.store_name"];
 * the key's default is EMPTY, so the name renders only when the owner
 * has actually set it, never a fabricated one), amount-due hero, and
 * an order summary in the MoneyBreakdown visual language. The public
 * pay-link view carries exactly one figure (the amount this link
 * collects) — no items or money split exist in it by design, so none
 * are shown. Token flow, expiry and every state keep their prior
 * logic and copy.
 */
import type { Metadata } from "next";
import {
  ensureDemoPaymentLink,
  listLiveLinkMethods,
  resolvePayLink,
} from "@/storefront-ux/pay-link-view";
import { getPublicSettings } from "@/lib/settings";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, intlLocale, pick } from "@/i18n/locale";
import { COMMON_STRINGS } from "@/i18n/dictionaries";
import { PAY_LINK_STRINGS } from "@/storefront-ux/pay-link-strings";
import { DigitText } from "@/components/ui/numerals";
import { Badge } from "@/components/ui/badge";
import { Icon, type IconName } from "@/components/ui/icon";
import type { PaymentLinkStatus } from "@/bd/payment-link";
import PayForm from "./PayForm";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return {
    title: pick(locale, PAY_LINK_STRINGS).payLinkMetaTitle,
    robots: { index: false, follow: false },
  };
}

const STATUS_BADGE: Record<PaymentLinkStatus, { tone: "success" | "warning" | "neutral"; icon: IconName }> = {
  active: { tone: "warning", icon: "clock" },
  paid: { tone: "success", icon: "check" },
  expired: { tone: "warning", icon: "clock" },
  cancelled: { tone: "neutral", icon: "x" },
};

/** Method brand labels per locale (brand terms; bn spellings match
 *  PayForm's method labels). */
const LIVE_METHOD_LABELS: Record<"bn" | "en", Record<string, string>> = {
  bn: { bkash: "বিকাশ", nagad: "নগদ", sslcommerz: "SSLCommerz" },
  en: { bkash: "bKash", nagad: "Nagad", sslcommerz: "SSLCommerz" },
};

export default async function PayPage({ params }: { params: { token: string } }) {
  await ensureDemoPaymentLink();
  // Doc 30: render in the visitor's resolved locale (cookie override,
  // else store default) — the view's purpose/status labels, the page
  // chrome below and all dates follow it.
  const locale = await getRequestLocale();
  const t = pick(locale, COMMON_STRINGS);
  const s = pick(locale, PAY_LINK_STRINGS);
  const resolved = await resolvePayLink(params.token, new Date(), locale);
  // Wave 2C: the banner must state what a payment here actually is
  // RIGHT NOW — real money via a live gateway, or sandbox simulation
  // only. Diagnosis failures degrade to the sandbox wording, which is
  // also what initiation would do.
  const liveMethods = await listLiveLinkMethods().catch(() => [] as string[]);
  const publicSettings = await getPublicSettings();
  const storeName = (publicSettings["general.store_name"] ?? "").trim();

  return (
    <main className="mx-auto min-h-screen w-full max-w-md px-4 py-8">
      {/* Brand block — the trust anchor for an SMS-landed page. The
          store tile always renders; the name only when configured. */}
      <header className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white"
        >
          <Icon name="store" size={22} />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-bold leading-tight text-text-main">
            {storeName || s.payLinkTitle}
          </h1>
          <p className="flex items-center gap-1 text-xs text-text-muted">
            <Icon name="shield" size={12} />
            {storeName ? s.payLinkSecure : s.payLinkOnline}
          </p>
        </div>
      </header>
      {liveMethods.length > 0 ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-emerald-700">
          <Icon name="shield" size={13} />
          {interpolate(s.payLinkLiveBanner, {
            methods: liveMethods
              .map((m) => pick(locale, LIVE_METHOD_LABELS)[m] ?? m)
              .join(", "),
          })}
        </p>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-amber-700">
          <Icon name="info" size={13} />
          {s.payLinkSandboxBanner}
        </p>
      )}

      {!resolved.ok && (
        <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-5">
          <p className="flex items-center gap-2 font-semibold text-rose-700">
            <Icon name="alert" size={17} />
            {s.payLinkNotFoundTitle}
          </p>
          <p className="mt-1 text-sm leading-6 text-rose-600">{s.payLinkNotFoundBody}</p>
        </div>
      )}

      {resolved.ok && (
        <section className="mt-6 rounded-2xl border border-border bg-card px-4 py-5 shadow-card sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-text-main">{resolved.view.purposeLabelBn}</p>
            <Badge
              tone={STATUS_BADGE[resolved.view.status].tone}
              icon={<Icon name={STATUS_BADGE[resolved.view.status].icon} size={12} />}
            >
              {resolved.view.statusLabelBn}
            </Badge>
          </div>

          {/* Amount hero — the one figure this link collects. The
              caption follows the link's state: "payable now" is only
              claimed while the link is actually active. */}
          <p className="mt-3 text-caption font-medium uppercase tracking-wide text-text-muted">
            {resolved.view.status === "active"
              ? s.payLinkAmountDue
              : resolved.view.status === "paid"
                ? s.payLinkAmountPaid
                : s.payLinkAmount}
          </p>
          <p className="mt-0.5 text-4xl font-bold text-brand-700">
            <DigitText text={resolved.view.amountFormatted} />
          </p>

          <dl className="mt-4 space-y-1.5 border-t border-border pt-3 text-sm">
            <div className="flex items-baseline justify-between">
              <dt className="text-text-muted">{s.payLinkOrder}</dt>
              <dd className="font-medium tabular-nums">{resolved.view.orderId}</dd>
            </div>
            <div className="flex items-baseline justify-between">
              <dt className="text-text-muted">{t.status}</dt>
              <dd className="font-medium">{resolved.view.statusLabelBn}</dd>
            </div>
            {resolved.view.status === "active" && (
              <div className="flex items-baseline justify-between">
                <dt className="text-text-muted">{s.payLinkExpires}</dt>
                <dd className="font-medium">
                  {new Date(resolved.view.expiresAt).toLocaleString(intlLocale(locale), { timeZone: "Asia/Dhaka" })}
                </dd>
              </div>
            )}
          </dl>

          {resolved.view.status === "active" && <PayForm token={params.token} />}

          {resolved.view.status === "paid" && (
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2.5 text-sm leading-6 text-emerald-700">
              <Icon name="check" size={16} className="mt-1 shrink-0" />
              <span>
                {s.payLinkPaidNotice}
                {resolved.view.paidAt
                  ? ` (${new Date(resolved.view.paidAt).toLocaleString(intlLocale(locale), { timeZone: "Asia/Dhaka" })})`
                  : ""}
              </span>
            </p>
          )}
          {resolved.view.status === "expired" && (
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-sm leading-6 text-amber-800">
              <Icon name="clock" size={16} className="mt-1 shrink-0" />
              <span>{s.payLinkExpiredNotice}</span>
            </p>
          )}
          {resolved.view.status === "cancelled" && (
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2.5 text-sm leading-6 text-text-muted">
              <Icon name="x" size={16} className="mt-1 shrink-0" />
              <span>{s.payLinkCancelledNotice}</span>
            </p>
          )}
        </section>
      )}
    </main>
  );
}
