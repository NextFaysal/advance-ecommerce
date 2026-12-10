import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@/checkout/validation";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { DataTable } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Money, formatPoisha } from "@/components/ui/money";
import { Phone } from "@/components/ui/phone";
import { Icon } from "@/components/ui/icon";
import { demoVendorFlags } from "@/vendors/flags";
import { vendorStore } from "@/vendors/db-store";
import { validatePublishReady } from "@/vendors/lifecycle";
import { defaultVendorKyc, vendorKycStatusLabel } from "@/vendors/kyc";
import { listVendorKyc } from "@/vendors/kyc-store";
import {
  getVendorMoneySummaryDb, listVendorPayoutRequestsAdmin,
} from "@/vendors/payout-store";
import { getProgrammeConfig } from "@/lib/programme-config";
import { normalizeMarketplaceConfig } from "@/vendors/policy";
import KycControl from "./kyc-control";
import VendorDocumentsControl from "./documents-control";
import VendorPayoutActions from "./payout-actions";
import RevokeVendorSessions from "./revoke-sessions";
import {
  ApplicationsQueue, CommissionLines, CreateVendorForm,
  ProductReviewQueue, VendorActions,
} from "./vendor-manage";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { VENDORS_STRINGS } from "./strings";

// Multi-vendor admin (Phase 2): complete vendor management.
// Page gate vendors.view; mutation controls render only with
// vendors.manage (API enforces it again). Flag module.multi_vendor
// OFF renders the lock panel (dynamic sidebar already hides the
// entry). All figures are money-core summaries over real rows:
// pending (not matured) is never presented as payable, debt is
// clawback-after-payment. Phones masked via <Phone>.
export const dynamic = "force-dynamic";

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  ACTIVE: "success",
  PENDING: "warning",
  SUSPENDED: "danger",
  REJECTED: "neutral",
};

export default async function AdminVendorsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("vendors.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="vendors.view" locale={locale} /></main>);
  const canManage = gate.user.permissions.includes("vendors.manage");
  const s = pick(locale, VENDORS_STRINGS);
  const STATUS_LABEL: Record<string, string> = { ACTIVE: s.statusActive, PENDING: s.statusPending, SUSPENDED: s.statusSuspended, REJECTED: s.statusRejected };
  await ensureDbFeatureFlags().catch(() => {});
  if (!demoVendorFlags.isEnabled("module.multi_vendor")) {
    return (
      <main className="space-y-6">
        <PageHeader title={s.title} description={s.lockedDesc} />
        <p role="status" className="rounded-2xl border border-border/60 bg-card px-5 py-4 text-sm text-text-muted shadow-xs">{s.locked}</p>
      </main>
    );
  }

  const [vendors, products, kycDoc, applications, emailRows, payouts, programme] =
    await Promise.all([
      vendorStore.listVendors(),
      vendorStore.listProducts(),
      listVendorKyc(),
      prisma.vendorApplication.findMany({
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      }).catch(() => []),
      prisma.vendor.findMany({
        where: { deletedAt: null },
        select: { id: true, email: true },
      }).catch(() => [] as { id: string; email: string | null }[]),
      listVendorPayoutRequestsAdmin().catch(() => []),
      getProgrammeConfig().catch(() => null),
    ]);
  const config = normalizeMarketplaceConfig(
    (programme?.marketplace ?? null) as never,
  );
  const emailOf = new Map(emailRows.map((r) => [r.id, r.email]));
  const summaries = await Promise.all(
    vendors.map(async (v) => ({
      vendorId: v.id,
      summary: await getVendorMoneySummaryDb(v.id),
      lines: [...(await vendorStore.listCommissionLines(v.id))].reverse().slice(0, 20),
    })),
  );
  const summaryOf = (id: string) => summaries.find((x) => x.vendorId === id)?.summary;
  const shopName = (id: string) => vendors.find((v) => v.id === id)?.shopName ?? id;
  const productCountOf = (id: string) => products.filter((p) => p.vendorId === id).length;
  const kycOf = (id: string) => kycDoc[id] ?? defaultVendorKyc(id);

  const pendingProducts = products.filter((p) => p.approval === "PENDING_REVIEW");
  const pendingApplications = applications.filter((a) => a.status === "PENDING");
  const kycQueue = vendors.filter((v) => {
    const status = kycDoc[v.id]?.status ?? v.kycStatus ?? "NOT_SUBMITTED";
    return status === "PENDING" || status === "DOCUMENTS_REQUESTED";
  });
  const total = (pickFn: (summary: NonNullable<ReturnType<typeof summaryOf>>) => number) =>
    summaries.reduce((acc, x) => acc + pickFn(x.summary), 0);

  const vendorRows = vendors.map((v) => ({
    shop: <span className="font-medium">{v.shopName}</span>,
    owner: v.ownerName !== "" ? v.ownerName : "—",
    phone: <Phone phone={v.phone} />,
    email: emailOf.get(v.id) ?? "—",
    commission: <span className="tnum">{`${(v.commissionBps / 100).toFixed(1)}%`}</span>,
    products: <span className="tnum font-mono tabular-nums">{productCountOf(v.id)}</span>,
    kyc: vendorKycStatusLabel(
      (kycDoc[v.id]?.status ?? v.kycStatus ?? "NOT_SUBMITTED") as never,
      locale,
    ),
    status: (
      <Badge tone={STATUS_TONE[v.status] ?? "neutral"}>{STATUS_LABEL[v.status] ?? v.status}</Badge>
    ),
  }));

  const reportRows = vendors.map((v) => {
    const summary = summaryOf(v.id);
    return {
      shop: <span className="font-medium">{v.shopName}</span>,
      orders: <span className="tnum font-mono tabular-nums">{summary?.orderCount ?? 0}</span>,
      base: <Money poisha={summary?.basePoisha ?? 0} />,
      commission: <Money poisha={summary?.commissionPoisha ?? 0} />,
      pending: <Money poisha={summary?.pendingPoisha ?? 0} />,
      payable: <Money poisha={summary?.payablePoisha ?? 0} />,
      paid: <Money poisha={summary?.paidOutPoisha ?? 0} />,
      held: <Money poisha={summary?.heldPoisha ?? 0} />,
      withdrawable: (
        <span className="font-semibold"><Money poisha={summary?.withdrawablePoisha ?? 0} /></span>
      ),
      debt: <Money poisha={summary?.debtPoisha ?? 0} />,
      refunds: <Money poisha={summary?.refundsPoisha ?? 0} />,
    };
  });

  return (
    <main className="min-w-0 space-y-6">
      <PageHeader title={s.title} description={s.description} breadcrumb={s.breadcrumb} />
      {!canManage ? (
        <p role="status" className="rounded-2xl border border-border/60 bg-card px-5 py-4 text-sm text-text-muted shadow-xs">
          {s.viewOnlyNote}
        </p>
      ) : null}
      <p className="text-small text-text-muted">
        {interpolate(s.gatesNote, {
          payout: config.requireKycForPayout ? s.gateOn : s.gateOff,
          listing: config.requireKycForSelling ? s.gateOn : s.gateOff,
          commission: (config.defaultCommissionBps / 100).toFixed(1),
        })}
      </p>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={s.statTotalVendors}
          value={String(vendors.length)}
          delta={interpolate(s.statActive, { count: vendors.filter((v) => v.status === "ACTIVE").length })}
          icon={<Icon name="store" size={22} />}
        />
        <StatCard
          label={s.statApplications}
          value={String(pendingApplications.length)}
          delta={s.statPendingDelta}
          icon={<Icon name="package" size={22} />}
        />
        <StatCard
          label={s.statPendingProducts}
          value={String(pendingProducts.length)}
          delta={s.statPendingDelta}
          deltaTone="down"
          icon={<Icon name="package" size={22} />}
        />
        <StatCard
          label={s.statKycQueue}
          value={String(kycQueue.length)}
          delta={s.statPendingDelta}
          icon={<Icon name="chart" size={22} />}
        />
        <StatCard
          label={s.statTotalSales}
          value={formatPoisha(total((x) => x.grossPoisha))}
          delta={interpolate(s.statLines, { count: total((x) => x.orderCount) })}
          icon={<Icon name="chart" size={22} />}
        />
        <StatCard
          label={s.statPendingMoney}
          value={formatPoisha(total((x) => x.pendingPoisha))}
          delta={s.statNetDelta}
          icon={<Icon name="banknote" size={22} />}
        />
        <StatCard
          label={s.statWithdrawable}
          value={formatPoisha(total((x) => x.withdrawablePoisha))}
          delta={`${s.statPayable}: ${formatPoisha(total((x) => x.payablePoisha))} · ${s.statHeld}: ${formatPoisha(total((x) => x.heldPoisha))}`}
          icon={<Icon name="banknote" size={22} />}
        />
        <StatCard
          label={s.statPaidOut}
          value={formatPoisha(total((x) => x.paidOutPoisha))}
          delta={`${s.statDebt}: ${formatPoisha(total((x) => x.debtPoisha))}`}
          icon={<Icon name="banknote" size={22} />}
        />
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-text-main">{s.queuesTitle}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            [s.queueApplications, pendingApplications.length],
            [s.queueProducts, pendingProducts.length],
            [s.queueKyc, kycQueue.length],
            [s.queuePayouts, payouts.filter((p) => p.status === "PENDING" || p.status === "APPROVED").length],
          ].map(([label, count]) => (
            <div key={String(label)} className="rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
              <p className="text-xs text-text-muted">{label}</p>
              <p className="tnum text-xl font-semibold text-text-main">{count}</p>
            </div>
          ))}
        </div>
      </section>

      {canManage ? (
        <ApplicationsQueue
          applications={applications.map((a) => ({
            id: a.id, shopName: a.shopName, ownerName: a.ownerName,
            phone: maskPhone(a.phone),
            email: a.email, district: a.district, division: a.division,
            note: a.note, status: a.status, rejectionReason: a.rejectionReason,
            createdAt: a.createdAt.toISOString(),
          }))}
        />
      ) : null}

      {canManage ? <CreateVendorForm defaultCommissionBps={config.defaultCommissionBps} /> : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-text-main">{s.vendorListTitle}</h2>
        {vendors.length === 0 ? (
          <EmptyState title={s.noVendorsTitle} description={s.noVendorsText} />
        ) : (
          <>
            <DataTable
              caption={s.vendorCaption}
              columns={[
                { key: "shop", header: s.colShop },
                { key: "owner", header: s.colOwner },
                { key: "phone", header: s.colPhone },
                { key: "email", header: s.emailCol },
                { key: "commission", header: s.colCommission },
                { key: "products", header: s.colProducts },
                { key: "kyc", header: s.kycCol },
                { key: "status", header: s.colStatus },
              ]}
              rows={vendorRows}
            />
            {canManage ? (
              <div className="space-y-3">
                <h3 className="text-base font-semibold text-text-main">{s.vendorActions}</h3>
                {vendors.map((v) => (
                  <VendorActions
                    key={v.id}
                    vendor={{
                      id: v.id, shopName: v.shopName, ownerName: v.ownerName,
                      status: v.status, commissionBps: v.commissionBps,
                      email: emailOf.get(v.id) ?? null,
                      descriptionBn: v.descriptionBn ?? null,
                      descriptionEn: v.descriptionEn ?? null,
                      addressLine: v.addressLine ?? null,
                      district: v.district ?? null, division: v.division ?? null,
                      payoutMethod: v.payoutMethod ?? null,
                      payoutAccountNote: v.payoutAccountNote ?? null,
                    }}
                  />
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-text-main">{s.reviewTitle}</h2>
        <p className="text-small leading-relaxed text-text-muted">{s.reviewDesc}</p>
        <div className="rounded-2xl border border-border/60 bg-card px-4 py-2 shadow-xs">
          <ProductReviewQueue
            products={products.map((p) => {
              const ready = validatePublishReady(p);
              return {
                id: p.id, vendorId: p.vendorId, shopName: shopName(p.vendorId),
                productName: p.productName, sku: p.sku, pricePoisha: p.pricePoisha,
                stock: p.stock ?? 0, approval: p.approval,
                rejectionReason: p.rejectionReason ?? null,
                productId: p.productId ?? null,
                publishReady: ready.ok, publishIssues: ready.issues,
                publishWarnings: ready.warnings,
              };
            })}
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-text-main">{s.kycTitle}</h2>
        {vendors.length === 0 ? (
          <p className="rounded-xl border border-border/60 bg-surface-2/60 px-3.5 py-2.5 text-small leading-relaxed text-text-muted">
            {s.noKyc}
          </p>
        ) : (
          <div className="space-y-3">
            {vendors.map((v) => {
              const record = kycOf(v.id);
              const status = (kycDoc[v.id]?.status ?? v.kycStatus ?? record.status) as typeof record.status;
              return (
                <div key={v.id}>
                  {canManage ? (
                    <KycControl
                      vendorId={v.id}
                      shopName={v.shopName}
                      initialStatus={status}
                      initialNote={record.note}
                    />
                  ) : (
                    <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
                      <span className="font-medium text-text-main">{v.shopName}</span>{" "}
                      <span className="text-sm text-text-muted">
                        {interpolate(s.kycCurrent, { status: vendorKycStatusLabel(status, locale) })}
                      </span>
                    </div>
                  )}
                  <div className="mt-2 rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
                    <VendorDocumentsControl vendorId={v.id} canManage={canManage} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="text-small leading-relaxed text-text-muted">{s.kycNote}</p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-text-main">{s.reportsTitle}</h2>
        <p className="text-small leading-relaxed text-text-muted">{s.reportsDesc}</p>
        {vendors.length === 0 ? (
          <p className="rounded-xl border border-border/60 bg-surface-2/60 px-3.5 py-2.5 text-small leading-relaxed text-text-muted">
            {s.noPayoutSummary}
          </p>
        ) : (
          <DataTable
            caption={s.payoutCaption}
            columns={[
              { key: "shop", header: s.colShop },
              { key: "orders", header: s.colOrders },
              { key: "base", header: s.colBase },
              { key: "commission", header: s.colCommission },
              { key: "pending", header: s.colPending },
              { key: "payable", header: s.colPayable },
              { key: "paid", header: s.colPaid },
              { key: "held", header: s.colHeld },
              { key: "withdrawable", header: s.colWithdrawable },
              { key: "debt", header: s.colDebt },
              { key: "refunds", header: s.colRefunds },
            ]}
            rows={reportRows}
          />
        )}
      </section>

      {canManage && vendors.length > 0 ? (
        <CommissionLines
          vendors={vendors.map((v) => ({
            id: v.id,
            shopName: v.shopName,
            lines: (summaries.find((x) => x.vendorId === v.id)?.lines ?? []).map((line) => ({
              id: line.id ?? "",
              orderId: line.orderId,
              basePoisha: line.basePoisha ?? line.grossPoisha,
              commissionBps: line.commissionBps,
              commissionPoisha: line.commissionPoisha,
              vendorEarningPoisha: line.vendorEarningPoisha,
              adjustmentPoisha: line.adjustmentPoisha ?? 0,
              status: line.status ?? "PAYABLE",
            })),
          }))}
        />
      ) : null}

      <VendorPayoutActions canManage={canManage} />

      {canManage ? <RevokeVendorSessions /> : null}
    </main>
  );
}
