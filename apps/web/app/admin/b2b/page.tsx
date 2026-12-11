import { PageHeader } from "@/admin-shell/PageHeader";
import { StatCard } from "@/components/ui/stat-card";
import { formatPoisha } from "@/components/ui/money";
import { Icon } from "@/components/ui/icon";
import { b2bFlagMismatch, demoB2bFlags, isB2bEnabled } from "@/b2b/flags";
import { maskPhone } from "@/checkout/phone";
import { hasPermission } from "@/lib/rbac";
import { B2bQuotationsCard, type B2bQuotationRow } from "./quotations-card";
import { B2bCustomersCard, type B2bCustomerRow } from "./customers-card";
import { B2bRecordPaymentCard } from "./record-payment-card";
import { B2bAgingCard } from "./aging-card";
import { b2bOutstandingByPhone } from "@/b2b/balances";
import { B2bGroupsCard } from "./groups-card";
import { B2bTiersCard } from "./tiers-card";
import { b2bStore } from "@/b2b/db-store";
import { readB2bRequestMetaMap } from "@/b2b/requests";
import { checkCredit, effectiveQuotationStatus } from "@/b2b/service";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { B2B_STRINGS } from "./strings";

// B2B / Wholesale admin — Agent 25, Step 48 (A12); real data wired 2026-10-25.
// Locked state: while module.b2b is OFF in the feature_flags TABLE
// (seeded default, paid add-on), the page renders the lock panel,
// matching the API's 403 FEATURE_LOCKED — the same pattern as riders /
// resellers. demoB2bFlags delegates to the unified flag reader,
// hydrated from the DB below. Customers and quotations come from the
// Prisma b2bStore (B2bCustomer / B2bQuotation tables — the same store
// the B2B API serves); the page-local SAMPLE rows are gone.
// Credit state is computed with the real checkCredit() and quotation
// status with effectiveQuotationStatus(). Customer lifecycle (create /
// approve / suspend / credit limit) lives in customers-card.tsx (W1);
// phones are masked server-side before they reach that client card, and
// b2b.manage decides whether its edit controls render at all.
// oldestDueDate + tradeLicenseNo are persisted columns since migration
// 20261025112500_b2b_credit_dates_and_order_vat (wave 7), so the
// overdue-by-date rule in checkCredit fires for stored customers too —
// the overdue count below reflects the full rule (limit + status +
// due date), not a degraded subset.

export const dynamic = "force-dynamic";

export default async function AdminB2bPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("b2b.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="b2b.view" locale={locale} /></main>);
  const s = pick(locale, B2B_STRINGS);
  await ensureDbFeatureFlags();
  // W8 (audit Medium #10): surface flag mismatch loudly in BOTH
  // directions. Portal-without-admin is shown on this locked page
  // (the only admin surface reachable in that state — sidebar nav
  // stays hidden while module.b2b is OFF, per the dynamic-sidebar
  // rule); admin-without-portal banners the working page below.
  const flagMismatch = b2bFlagMismatch(
    isB2bEnabled(demoB2bFlags),
    demoB2bFlags.isEnabled("module.b2b_portal"),
  );
  if (!isB2bEnabled(demoB2bFlags)) {
    return (
      <main className="space-y-6">
        <PageHeader title={s.title} subtitle={s.lockedDesc} />
        <p role="status">{s.locked}</p>
        {flagMismatch === "portal-without-admin" ? (
          <p role="alert" className="rounded-xl bg-warning-soft px-3 py-2 text-sm text-text-main">
            {s.flagPortalWithoutAdmin}
          </p>
        ) : null}
      </main>
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const [customers, quotations, requestMeta] = await Promise.all([
    b2bStore.listCustomers(),
    b2bStore.listQuotations(),
    readB2bRequestMetaMap(),
  ]);
  const approvalQueue = customers.filter((c) => c.approvalStatus === "PENDING");
  // W2: displayed outstanding is ORDER-DERIVED (src/b2b/balances.ts),
  // never the stored duePoisha cache db-store maps into
  // outstandingPoisha — payments/cancels/returns must show at once.
  const derivedOutstanding = await b2bOutstandingByPhone(customers.map((c) => c.phone));
  const outstandingOf = (c: (typeof customers)[number]) =>
    derivedOutstanding.get(c.phone) ?? 0;
  const totalOutstanding = customers.reduce((s, c) => s + outstandingOf(c), 0);
  const overdueCount = customers.filter(
    (c) => checkCredit({ ...c, outstandingPoisha: outstandingOf(c) }, 0, todayIso).overdue,
  ).length;
  const businessName = (id: string) =>
    customers.find((c) => c.id === id)?.businessName ?? id;

  // Masked before serialization: the client card never receives a
  // full phone number (edit-phone is "new number or leave blank").
  const customerRows: B2bCustomerRow[] = customers.map((c) => ({
    id: c.id,
    businessName: c.businessName,
    contactName: c.contactName,
    phoneMasked: maskPhone(c.phone),
    tradeLicenseNo: c.tradeLicenseNo,
    approvalStatus: c.approvalStatus,
    creditLimitPoisha: c.creditLimitPoisha,
    outstandingPoisha: outstandingOf(c),
    paymentTermsDays: c.paymentTermsDays,
    oldestDueDate: c.oldestDueDate,
    createdAt: c.createdAt,
  }));
  const canManage = hasPermission(gate.user.permissions, "b2b.manage");

  // W3: quotation management (RFQ review / re-price / send / recall /
  // extend / create) lives in quotations-card.tsx; the page passes
  // stored + effective status and the RFQ source marker. Convert is
  // rendered by the card only for ACCEPTED + b2b.manage.
  const quotationCardRows: B2bQuotationRow[] = quotations.map((q) => {
    const request = requestMeta[q.id] ?? null;
    return {
      id: q.id,
      b2bCustomerId: q.b2bCustomerId,
      businessName: businessName(q.b2bCustomerId),
      status: q.status,
      // A DRAFT buyer RFQ is a request, not an offer, so its
      // placeholder validUntil never makes it read EXPIRED here
      // (src/b2b/requests.ts).
      effectiveStatus:
        request !== null && q.status === "DRAFT"
          ? "DRAFT"
          : effectiveQuotationStatus(q, todayIso),
      source: request !== null ? "BUYER_RFQ" : "STAFF_CREATED",
      channel: request?.channel ?? null,
      note: request?.note ? request.note : null,
      desiredDate: request?.desiredDate ?? null,
      submittedAt: request?.submittedAt ?? null,
      lines: q.lines,
      totalPoisha: q.totalPoisha,
      validUntil: q.validUntil,
      convertedOrderId: q.convertedOrderId,
      createdAt: q.createdAt,
    };
  });

  return (
    <main className="space-y-6">
      <PageHeader title={s.title} subtitle={s.description} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label={s.statCustomers} value={String(customers.length)} delta={interpolate(s.statPending, { count: approvalQueue.length })} icon={<Icon name="users" size={22} />} />
        <StatCard label={s.statOutstanding} value={formatPoisha(totalOutstanding)} delta={s.statOutstandingDelta} icon={<Icon name="banknote" size={22} />} />
        <StatCard label={s.statOverdue} value={String(overdueCount)} delta={overdueCount > 0 ? s.statOverdueYes : s.statOverdueNo} deltaTone={overdueCount > 0 ? "down" : "up"} icon={<Icon name="clock" size={22} />} />
        <StatCard label={s.statQuotations} value={String(quotations.length)} delta={s.statQuotationsDelta} icon={<Icon name="tag" size={22} />} />
      </div>

      {flagMismatch === "admin-without-portal" ? (
        <p role="alert" className="rounded-xl bg-warning-soft px-3 py-2 text-sm text-text-main">
          {s.flagAdminWithoutPortal}
        </p>
      ) : null}

      <p className="rounded-xl bg-success-soft px-3 py-2 text-xs text-text-main">
        {s.creditRuleNote}
        </p>

      <B2bCustomersCard customers={customerRows} canManage={canManage} />

      <B2bRecordPaymentCard
        customers={customers.map((c) => ({
          id: c.id,
          businessName: c.businessName,
          contactName: c.contactName,
          outstandingPoisha: outstandingOf(c),
        }))}
        canManage={canManage}
      />

      <B2bAgingCard />

      <section className="space-y-3">
        <h2 className="font-display text-lg font-semibold">{s.groupPricingTitle}</h2>
        <B2bGroupsCard canManage={canManage} />
        <B2bTiersCard canManage={canManage} />
      </section>

      <B2bQuotationsCard
        quotations={quotationCardRows}
        approvedCustomers={customers
          .filter((c) => c.approvalStatus === "APPROVED")
          .map((c) => ({ id: c.id, businessName: c.businessName }))}
        canManage={canManage}
      />
    </main>
  );
}
