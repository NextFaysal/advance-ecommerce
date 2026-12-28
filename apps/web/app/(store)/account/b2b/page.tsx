/**
 * /account/b2b — B2B buyer portal (ADV-14, doc 22).
 *
 * A section INSIDE the customer account: the session is the account's
 * own customer_session (src/customer-auth) — there is no separate B2B
 * login. The B2B profile is the B2bCustomer row carrying the same
 * phone as the account; every figure on this page comes from that row
 * or from the customer's real orders/payments (src/b2b/portal.ts):
 *   - credit used = order-derived outstanding (src/b2b/balances.ts,
 *     the same figure credit enforcement uses — W2);
 *   - available credit = limit − used, computed and labelled হিসাব;
 *   - per-order dues computed from Payment / Refund rows, with the
 *     per-order b2bDueDate + overdue badge (W4/W5).
 * Accepting a quotation runs the wave-27 conversion service — the
 * order is created at the quotation's contract prices and the credit
 * rules (limit / overdue / approval) answer with their own refusals.
 *
 * States: module.b2b_portal OFF → locked notice; logged out → the
 * account page (login forms); no B2B profile on the account's phone →
 * a clear "B2B অ্যাকাউন্ট নয়" state; profile present → dashboard
 * (approval status shown as recorded, incl. PENDING / SUSPENDED).
 *
 * Invoices (W5, audit Medium #14): each order links the customer
 * invoice PDF route (/api/v1/public/account/orders/[id]/invoice.pdf,
 * ownership-checked) and /track with the order number prefilled
 * (the track page takes no phone param — phone is POST-only there).
 *
 * W5: staff DRAFT quotations are hidden (only the buyer's own RFQ
 * drafts show, as under-review); SENT/ACCEPTED quotations disclose
 * estimated shipping + grand total before accept; an ACCEPTED
 * quotation whose conversion was refused gets retry (address form)
 * + withdraw, and expires validUntil + 7 days (portal.ts).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentCustomer } from "@/customer-auth/auth";
import {
  buildB2bPortalDashboard,
  getB2bProfileByPhone,
  isB2bPortalEnabled,
  type B2bPortalOrder,
  type B2bPortalQuotation,
} from "@/b2b/portal";
import { listB2bPortalPriceList } from "@/b2b/group-pricing";
import { formatDisplayDate } from "@/lib/format-date";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { ACCOUNT_STRINGS, type AccountStrings } from "../strings";
import { Money } from "@/components/ui/money";
import { Icon } from "@/components/ui/icon";
import QuotationActions from "./quotation-actions";
import { B2B_PORTAL_STRINGS, type B2bPortalStrings } from "./strings";
import type { B2bPortalDeliveryPrefill } from "@/b2b/portal";
import B2bRequestTools from "./request-tools";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  return {
    title: s.b2bMetaTitle,
    description: s.b2bMetaDescription,
    robots: { index: false, follow: false },
  };
}

function approvalLabel(s: AccountStrings, status: string): string {
  switch (status) {
    case "APPROVED": return s.b2bApprovalApproved;
    case "PENDING": return s.b2bApprovalPending;
    case "REJECTED": return s.b2bApprovalRejected;
    case "SUSPENDED": return s.b2bApprovalSuspended;
    default: return status;
  }
}

function quotationStatusLabel(s: AccountStrings, status: string): string {
  switch (status) {
    case "DRAFT": return s.b2bQuoteDraft;
    case "SENT": return s.b2bQuoteSent;
    case "ACCEPTED": return s.b2bQuoteAccepted;
    case "REJECTED": return s.b2bQuoteRejected;
    case "EXPIRED": return s.b2bQuoteExpired;
    case "CONVERTED": return s.b2bQuoteConverted;
    default: return status;
  }
}

function paymentStatusLabel(s: AccountStrings, status: string): string {
  switch (status) {
    case "UNPAID": return s.b2bPayUnpaid;
    case "PARTIAL": return s.b2bPayPartial;
    case "PAID": return s.b2bPayPaid;
    case "REFUNDED": return s.b2bPayRefunded;
    case "PARTIALLY_REFUNDED": return s.b2bPayPartiallyRefunded;
    default: return status;
  }
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card" aria-label={title}>
      <h2 className="text-base font-bold text-text-main">{title}</h2>
      {children}
    </section>
  );
}

function QuotationBlock({ quotation, locale, s, w, prefill }: { quotation: B2bPortalQuotation; locale: Locale; s: AccountStrings; w: B2bPortalStrings; prefill: B2bPortalDeliveryPrefill }) {
  const status = quotation.effectiveStatus;
  const isRfqDraft = quotation.request !== null && quotation.status === "DRAFT";
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-text-main">
          {s.b2bQuotation} <span className="text-text-muted">#{quotation.id.slice(-8)}</span>
        </p>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong">
          {isRfqDraft ? s.b2bRfqPendingReview : quotationStatusLabel(s, status)}
        </span>
      </div>
      <p className="mt-1 text-xs leading-5 text-text-muted">
        {formatDisplayDate(quotation.createdAt, locale)}
        {quotation.request
          ? ` · ${interpolate(s.b2bRfqSubmittedPrefix, { channel: quotation.request.channel === "BULK_CSV" ? s.b2bRfqSubmittedBulk : s.b2bRfqSubmittedForm })}` +
            (quotation.request.desiredDate
              ? ` · ${interpolate(s.b2bDesiredDate, { date: formatDisplayDate(quotation.request.desiredDate, locale) })}`
              : "")
          : quotation.validUntil
            ? ` · ${interpolate(s.b2bValidUntil, { date: formatDisplayDate(quotation.validUntil, locale) })}`
            : ""}
        {status === "CONVERTED" && quotation.convertedOrderId
          ? ` · ${s.b2bConvertedSeeOrders}`
          : ""}
      </p>
      {quotation.request?.note ? (
        <p className="mt-1 text-xs leading-5 text-text-muted">{interpolate(s.b2bYourNote, { note: quotation.request.note })}</p>
      ) : null}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-text-muted">
              <th className="py-1 pr-3 font-medium">{s.b2bColProduct}</th>
              <th className="py-1 pr-3 font-medium">{s.b2bColQuantity}</th>
              <th className="py-1 pr-3 font-medium">{s.b2bColUnitPrice}</th>
              <th className="py-1 font-medium">{s.b2bColTotal}</th>
            </tr>
          </thead>
          <tbody>
            {quotation.lines.map((l, i) => (
              <tr key={`${l.variantId}-${i}`} className="border-t border-border">
                <td className="py-1.5 pr-3 text-text-main">
                  {l.productName} <span className="text-text-muted">({l.sku})</span>
                </td>
                <td className="py-1.5 pr-3 text-text-main">{l.quantity}</td>
                <td className="py-1.5 pr-3 text-text-main"><Money poisha={l.unitPricePoisha} /></td>
                <td className="py-1.5 text-text-main"><Money poisha={l.unitPricePoisha * l.quantity} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <dt className="text-text-muted">{w.linesSubtotal}</dt>
          <dd className="font-semibold text-text-main">
            <Money poisha={quotation.linesSubtotalPoisha} />
          </dd>
        </div>
        {quotation.shippingEstimate ? (
          <>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-text-muted">{w.shippingEstimate}</dt>
              <dd className="font-semibold text-text-main">
                {quotation.shippingEstimate.shippingPoisha !== null ? (
                  <Money poisha={quotation.shippingEstimate.shippingPoisha} />
                ) : (
                  <>
                    <Money poisha={quotation.shippingEstimate.shippingMinPoisha ?? 0} />
                    {" – "}
                    <Money poisha={quotation.shippingEstimate.shippingMaxPoisha ?? 0} />
                  </>
                )}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="font-bold text-text-main">{w.grandTotalEstimate}</dt>
              <dd className="font-bold text-text-main">
                {quotation.shippingEstimate.grandTotalPoisha !== null ? (
                  <Money poisha={quotation.shippingEstimate.grandTotalPoisha} />
                ) : (
                  <>
                    <Money poisha={quotation.shippingEstimate.grandTotalMinPoisha ?? 0} />
                    {" – "}
                    <Money poisha={quotation.shippingEstimate.grandTotalMaxPoisha ?? 0} />
                  </>
                )}
              </dd>
            </div>
            <p className="text-xs leading-5 text-text-muted">
              {quotation.shippingEstimate.basis === "saved_address"
                ? interpolate(w.shippingBasisSaved, { district: quotation.shippingEstimate.district ?? "" })
                : quotation.shippingEstimate.basis === "last_order"
                  ? interpolate(w.shippingBasisLastOrder, { district: quotation.shippingEstimate.district ?? "" })
                  : w.shippingBasisRange}
            </p>
          </>
        ) : (
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="font-bold text-text-main">{s.b2bGrandTotal}</dt>
            <dd className="font-bold text-text-main">
              <Money poisha={quotation.totalPoisha} />
            </dd>
          </div>
        )}
      </dl>
      {quotation.status === "ACCEPTED" && status === "EXPIRED" ? (
        <p className="mt-3 rounded-lg bg-warning-soft px-3 py-2 text-sm leading-6 text-warning-solid" role="alert">
          {w.acceptedExpiredNote}
          {quotation.acceptedExpiresAt
            ? ` ${interpolate(w.acceptedExpires, { date: formatDisplayDate(quotation.acceptedExpiresAt, locale) })}`
            : ""}
        </p>
      ) : null}
      {status === "SENT" || status === "ACCEPTED" ? (
        <div className="mt-3">
          <QuotationActions
            quotationId={quotation.id}
            mode={status}
            prefill={prefill}
            shippingEstimate={quotation.shippingEstimate}
            acceptedExpiresAt={
              quotation.acceptedExpiresAt
                ? formatDisplayDate(quotation.acceptedExpiresAt, locale)
                : null
            }
          />
        </div>
      ) : null}
    </li>
  );
}

function OrderRow({ order, locale, s, w }: { order: B2bPortalOrder; locale: Locale; s: AccountStrings; w: B2bPortalStrings }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <a
          href={order.trackUrl}
          className="text-sm font-semibold text-text-main hover:text-primary-strong hover:underline"
        >
          {order.orderNo}
        </a>
        <span className="text-xs text-text-muted">{formatDisplayDate(order.createdAt, locale)}</span>
      </div>
      <p className="mt-1 text-xs leading-5 text-text-muted">
        {interpolate(s.b2bOrderStatusLine, { status: order.status })} · {interpolate(s.b2bOrderPaymentLine, { status: paymentStatusLabel(s, order.paymentStatus) })}
        {order.isB2bCreditOrder ? ` ${s.b2bCreditOrderSuffix}` : ""}
      </p>
      {order.b2bDueDate && order.duePoisha > 0 ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs leading-5 text-text-muted">
          <span>{interpolate(w.dueDate, { date: formatDisplayDate(order.b2bDueDate, locale) })}</span>
          {order.overdue ? (
            <span className="rounded-full bg-danger-soft px-2 py-0.5 font-semibold text-danger">
              {w.overdueBadge}
            </span>
          ) : order.b2bDueDate === todayIso ? (
            <span className="rounded-full bg-warning-soft px-2 py-0.5 font-semibold text-warning-solid">
              {w.dueTodayBadge}
            </span>
          ) : null}
        </p>
      ) : null}
      <dl className="mt-1.5 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-text-muted">{s.b2bColTotal}</dt>
          <dd className="font-semibold text-text-main"><Money poisha={order.totalPoisha} /></dd>
        </div>
        <div>
          <dt className="text-xs text-text-muted">{s.b2bPaid}</dt>
          <dd className="font-semibold text-text-main"><Money poisha={order.paidPoisha} /></dd>
        </div>
        <div>
          <dt className="text-xs text-text-muted">{s.b2bDue}</dt>
          <dd className="font-semibold text-text-main"><Money poisha={order.duePoisha} /></dd>
        </div>
      </dl>
      <p className="mt-2 flex flex-wrap gap-3 text-sm">
        <a href={order.invoiceUrl} className="font-semibold text-primary-strong hover:underline">
          {w.invoicePdf}
        </a>
        <a href={order.trackUrl} className="font-semibold text-primary-strong hover:underline">
          {w.trackOrder}
        </a>
      </p>
    </li>
  );
}

export default async function B2bPortalPage({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const priceSearch =
    typeof searchParams?.priceQ === "string" ? searchParams.priceQ.trim() : "";
  const pricePageRaw = Number(
    typeof searchParams?.pricePage === "string" ? searchParams.pricePage : "1",
  );
  const pricePage = Number.isFinite(pricePageRaw) ? pricePageRaw : 1;
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const w = pick(locale, B2B_PORTAL_STRINGS);
  if (!isB2bPortalEnabled()) {
    return (
      <main className="mx-auto w-full max-w-md px-4 py-10">
        <div className="rounded-2xl border border-border bg-card p-6 shadow-card">
          <h1 className="font-display text-xl font-bold text-text-main">{s.b2bPortal}</h1>
          <p role="status" className="mt-3 text-sm leading-7 text-text-muted">
            {s.b2bLockedNotice}
          </p>
          <p className="mt-3 text-sm">
            <a href="/account" className="font-semibold text-primary-strong hover:underline">
              {s.backToMyAccount}
            </a>
          </p>
        </div>
      </main>
    );
  }

  const customer = await getCurrentCustomer();
  if (customer === null) redirect("/account");

  const profile = await getB2bProfileByPhone(customer.phone);
  if (profile === null) {
    return (
      <main className="mx-auto w-full max-w-md px-4 py-10">
        <div className="rounded-2xl border border-border bg-card p-6 shadow-card">
          <h1 className="font-display text-xl font-bold text-text-main">{s.b2bNotAccountHeading}</h1>
          <p className="mt-3 text-sm leading-7 text-text-muted">
            {interpolate(s.b2bNotAccountBody, { phone: customer.phoneMasked })}
          </p>
          <p className="mt-3 text-sm">
            <a href="/account" className="font-semibold text-primary-strong hover:underline">
              {s.backToMyAccount}
            </a>
          </p>
        </div>
      </main>
    );
  }

  // W7: the displayed price list is searched/paginated (25 products
  // a page); the RFQ picker keeps its own unfiltered first-100 list
  // so searching the price list never shrinks what can be requested
  // (bulk CSV covers anything beyond the picker).
  const [dashboard, priceList, requestPriceList] = await Promise.all([
    buildB2bPortalDashboard(customer, profile),
    listB2bPortalPriceList(profile.id, {
      page: pricePage,
      pageSize: 25,
      search: priceSearch,
    }),
    listB2bPortalPriceList(profile.id, { page: 1, pageSize: 100 }),
  ]);
  const pricePageHref = (page: number) =>
    `/account/b2b?pricePage=${page}${
      priceSearch === "" ? "" : `&priceQ=${encodeURIComponent(priceSearch)}`
    }`;
  const { company } = dashboard;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10">
      <p className="text-sm">
        <a href="/account" className="font-semibold text-primary-strong hover:underline">
          {s.backToAccount}
        </a>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-strong text-white"
        >
          <Icon name="store" size={18} />
        </span>
        <h1 className="font-display text-2xl font-bold text-text-main">{company.businessName}</h1>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong">
          {approvalLabel(s, company.approvalStatus)}
        </span>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.b2bPortalIntro}
      </p>

      <Card title={s.b2bCompanyCredit}>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-text-muted">{s.b2bContactPerson}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">{company.contactName}</dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.b2bTradeLicense}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">{company.tradeLicenseNo ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.b2bCreditLimit}</dt>
            <dd className="mt-0.5 font-semibold text-text-main"><Money poisha={company.creditLimitPoisha} /></dd>
          </div>
          <div>
            <dt className="text-text-muted">{w.creditUsedDerived}</dt>
            <dd className="mt-0.5 font-semibold text-text-main"><Money poisha={company.creditUsedPoisha} /></dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.b2bCreditAvailable}</dt>
            <dd className="mt-0.5 font-semibold text-text-main"><Money poisha={company.availableCreditPoisha} /></dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.b2bOldestDue}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">
              {company.oldestDueDate ? formatDisplayDate(company.oldestDueDate, locale) : "—"}
              {company.overdue ? (
                <span className="ml-2 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-semibold text-danger">
                  {w.overdueBadge}
                </span>
              ) : null}
            </dd>
          </div>
        </dl>
        {company.overdue ? (
          <p className="mt-3 rounded-lg bg-warning-soft px-3 py-2 text-sm leading-6 text-warning-solid" role="alert">
            {s.b2bOverdueWarning} {w.oldestDueOverdue}
          </p>
        ) : null}
        {company.approvalStatus !== "APPROVED" ? (
          <p className="mt-3 rounded-lg bg-warning-soft px-3 py-2 text-sm leading-6 text-warning-solid" role="alert">
            {s.b2bApprovalWarningBefore} {approvalLabel(s, company.approvalStatus)} {s.b2bApprovalWarningAfter}
          </p>
        ) : null}
      </Card>

      <Card title={s.b2bPriceList}>
        <p className="mt-2 text-sm leading-6 text-text-muted">
          {priceList.group
            ? interpolate(s.b2bPriceListGroup, { name: priceList.group.name, pct: priceList.group.discountBps / 100 })
            : s.b2bPriceListNoGroup}{" "}
          {s.b2bPriceListSuffix}
        </p>
        <p className="mt-1 text-sm leading-6 text-text-muted">{w.tierNote}</p>
        <form method="get" action="/account/b2b" className="mt-3 flex flex-wrap items-end gap-2">
          <label className="block min-w-56 flex-1">
            <span className="mb-1 block text-xs font-medium text-text-muted">
              {w.priceSearchLabel}
            </span>
            <input
              type="search"
              name="priceQ"
              defaultValue={priceSearch}
              placeholder={w.priceSearchPlaceholder}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-ring"
            />
          </label>
          <button
            type="submit"
            className="h-10 rounded-xl bg-primary-strong px-4 text-sm font-semibold text-white"
          >
            {w.priceSearchBtn}
          </button>
          {priceSearch !== "" ? (
            <a
              href="/account/b2b"
              className="flex h-10 items-center rounded-xl border border-border px-4 text-sm font-semibold text-primary-strong"
            >
              {w.priceSearchClear}
            </a>
          ) : null}
        </form>
        {priceList.products.length === 0 ? (
          <p className="mt-3 text-sm leading-6 text-text-muted">
            {priceSearch === "" ? s.b2bNoActiveProducts : w.priceNoSearchResults}
          </p>
        ) : (
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-text-muted">
                  <th className="py-1 pr-3 font-medium">{s.b2bColProductSku}</th>
                  <th className="py-1 pr-3 font-medium">{s.b2bColStock}</th>
                  <th className="py-1 pr-3 font-medium">{s.b2bColCataloguePrice}</th>
                  <th className="py-1 font-medium">{s.b2bColYourPrice}</th>
                </tr>
              </thead>
              <tbody>
                {priceList.products.map((product) => (
                  <tr key={product.variantId} className="border-t border-border">
                    <td className="py-1.5 pr-3 text-text-main">
                      {product.productNameBn}{" "}
                      <span className="text-text-muted">
                        ({product.sku}
                        {product.attributesLabel ? ` · ${product.attributesLabel}` : ""})
                      </span>
                      {product.priceOnRequest ? (
                        <span className="block text-xs text-text-muted">
                          {s.b2bPriceOnRequestNote}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-3 text-text-main">{product.stock}</td>
                    <td className="py-1.5 pr-3 text-text-main">
                      <Money poisha={product.cataloguePricePoisha} />
                    </td>
                    <td className="py-1.5 text-text-main">
                      <Money poisha={product.effectivePricePoisha} />
                      <span className="block text-xs text-text-muted">
                        {product.pricingSource === "override"
                          ? s.b2bSourceOverride
                          : product.pricingSource === "group_discount"
                            ? s.b2bSourceGroupDiscount
                            : s.b2bSourceCatalogue}
                      </span>
                      {product.tierBreaks.length > 0 ? (
                        <span className="mt-1 block text-xs leading-5 text-primary-strong">
                          <span className="font-semibold">{w.tierBreaksLabel}:</span>{" "}
                          {product.tierBreaks.map((tierBreak, i) => (
                            <span key={tierBreak.minQty}>
                              {i > 0 ? " · " : ""}
                              {interpolate(w.tierBreakLine, { qty: tierBreak.minQty })}{" "}
                              <Money poisha={tierBreak.unitPricePoisha} />
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {priceList.totalProducts > 0 ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className="text-text-muted">
              {interpolate(w.pricePageInfo, {
                page: priceList.page,
                totalPages: priceList.totalPages,
                total: priceList.totalProducts,
              })}
            </p>
            <p className="flex gap-2">
              {priceList.page > 1 ? (
                <a
                  href={pricePageHref(priceList.page - 1)}
                  className="rounded-xl border border-border px-3 py-1.5 font-semibold text-primary-strong"
                >
                  {w.pricePrevPage}
                </a>
              ) : null}
              {priceList.page < priceList.totalPages ? (
                <a
                  href={pricePageHref(priceList.page + 1)}
                  className="rounded-xl border border-border px-3 py-1.5 font-semibold text-primary-strong"
                >
                  {w.priceNextPage}
                </a>
              ) : null}
            </p>
          </div>
        ) : null}
      </Card>

      <Card title={s.b2bRfqCardTitle}>
        <p className="mt-2 text-sm leading-6 text-text-muted">
          {s.b2bRfqIntro}
        </p>
        <B2bRequestTools products={requestPriceList.products} />
      </Card>

      <Card title={s.b2bMyQuotations}>
        {dashboard.quotations.length === 0 ? (
          <p className="mt-3 text-sm leading-6 text-text-muted">
            {s.b2bNoQuotations}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {dashboard.quotations.map((q) => (
              <QuotationBlock key={q.id} quotation={q} locale={locale} s={s} w={w} prefill={dashboard.deliveryPrefill} />
            ))}
          </ul>
        )}
      </Card>

      <Card title={s.b2bMyOrders}>
        {dashboard.orders.length === 0 ? (
          <p className="mt-3 text-sm leading-6 text-text-muted">{s.b2bNoOrders}</p>
        ) : (
          <ul className="divide-y divide-border">
            {dashboard.orders.map((o) => (
              <OrderRow key={o.id} order={o} locale={locale} s={s} w={w} />
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs leading-5 text-text-muted">
          {w.ordersNote}
        </p>
      </Card>
    </main>
  );
}
