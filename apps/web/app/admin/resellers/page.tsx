import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { demoResellerFlags, isResellerEnabled } from "@/reseller/flags";
import { buildDashboardsDb, listPriceEntries, listResellerPortalPinStates, listWithdrawals } from "@/reseller/store";
import { listPayoutRequestsAdmin } from "@/reseller/payout-store";
import { computeMargin } from "@/reseller/pricing";
import { formatBdt } from "@/checkout/pricing";
import { CreateResellerForm } from "./create-reseller-form";
import PayoutActions from "./payout-actions";
import { PortalPinActions } from "./portal-pin-actions";
import { RevokeResellerSessions } from "./revoke-sessions";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { RESELLERS_STRINGS } from "./strings";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

// Resellers admin — Agent 14, Step 46 (A5).
// Locked state: while module.reseller is OFF (the seeded default — this is a
// paid add-on), the page renders the lock panel instead of data, matching the
// API's 403 FEATURE_LOCKED. Unlocking is a feature-flag change by the Owner
// (Admin > Settings), never a code change.
// Data: Prisma DB via src/reseller/store.ts (dashboards are built by the
// same pure builder as before; wallet balances are ledger sums).
// Wave 6: each row also shows the reseller's attribution code and its
// ?ref= share link — orders placed through that link inside 30 days
// persist Order.resellerId and credit this reseller on DELIVERED.
// Wave 7: the create form below (CreateResellerForm) POSTs to
// /api/v1/admin/resellers — the create endpoint that did not exist
// before; new rows start PENDING_APPROVAL with their code generated.
// Responsive Wave R2: rebuilt on the standard admin design system
// (PageHeader + Card + desktop table / mobile card list, mirroring the
// customers/orders list pages) — data, actions and gating unchanged.
const thCls = "px-4 py-3 text-xs font-semibold text-text-muted";
const tdCls = "px-4 py-3";
const moneyCls = "px-4 py-3 font-mono tabular-nums";

function payoutTone(status: string): "warning" | "info" | "success" | "danger" | "neutral" {
  switch (status) {
    case "PENDING": return "warning";
    case "APPROVED": return "info";
    case "PAID": return "success";
    case "REJECTED": return "danger";
    default: return "neutral";
  }
}

export default async function AdminResellersPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("resellers.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="resellers.view" locale={locale} /></main>);
  const s = pick(locale, RESELLERS_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!isResellerEnabled(demoResellerFlags)) {
    return (
      <main>
        <PageHeader title={s.title} />
        <Card>
          <p role="status" className="text-sm leading-6 text-text-muted">{s.locked}</p>
        </Card>
      </main>
    );
  }
  const [dashboards, priceEntries, withdrawals, payoutRequests, portalPinStates] = await Promise.all([
    buildDashboardsDb(),
    listPriceEntries(),
    listWithdrawals(),
    listPayoutRequestsAdmin(),
    listResellerPortalPinStates(),
  ]);
  // Share-link base: the public storefront origin (NEXT_PUBLIC_APP_URL,
  // same env the bd-tools payment links use). Unset locally -> the
  // path-only form is shown, which still carries the code truthfully.
  const appBaseUrl = process.env["NEXT_PUBLIC_APP_URL"] ?? "";
  const dateFmt = (iso: string) =>
    new Date(iso).toLocaleDateString(locale === "bn" ? "bn-BD" : "en-GB");
  return (
    <main className="space-y-6">
      <PageHeader title={s.title} description={s.liveData} />
      <CreateResellerForm />

      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-main">{s.listTitle}</h2>
        <p className="max-w-3xl text-small text-text-muted">{s.pinNote}</p>
        {dashboards.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong bg-surface-2/40 px-4 py-3">
            <p className="text-small text-text-muted">{s.emptyResellers}</p>
          </div>
        ) : (
          <>
            {/* Desktop table — hidden under md (card list below takes over). */}
            <div className="hidden overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs md:block">
              <table className="w-full min-w-[1080px] border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-surface-2/80">
                    <th scope="col" className={thCls}>{s.colReseller}</th>
                    <th scope="col" className={thCls}>{s.colPhone}</th>
                    <th scope="col" className={thCls}>{s.colTier}</th>
                    <th scope="col" className={thCls}>{s.colCommission}</th>
                    <th scope="col" className={thCls}>{s.colLifetimeSales}</th>
                    <th scope="col" className={thCls}>{s.colLifetimeCommission}</th>
                    <th scope="col" className={thCls}>{s.colWallet}</th>
                    <th scope="col" className={thCls}>{s.colPendingWithdrawal}</th>
                    <th scope="col" className={thCls}>{s.colReferralCode}</th>
                    <th scope="col" className={thCls}>{s.colShareLink}</th>
                    <th scope="col" className={thCls}>{s.colPortalPin}</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboards.map((d) => (
                    <tr key={d.resellerId} className="border-t border-border/60 align-top transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60">
                      <td className={`${tdCls} font-medium`}>{d.name}</td>
                      <td className={`${tdCls} font-mono text-small tabular-nums text-text-muted`}>{d.phoneMasked}</td>
                      <td className={tdCls}>
                        {d.tier}
                        {d.nextTier ? (
                          <span className="block text-caption text-text-subtle">
                            ({interpolate(s.nextTier, { tier: d.nextTier, amount: formatBdt(d.toNextTierPoisha) })})
                          </span>
                        ) : null}
                      </td>
                      <td className={`${moneyCls}`}>{(d.commissionBps / 100).toFixed(1)}%</td>
                      <td className={moneyCls}>{formatBdt(d.lifetimeSalesPoisha)}</td>
                      <td className={moneyCls}>{formatBdt(d.lifetimeCommissionPoisha)}</td>
                      <td className={`${moneyCls} font-semibold`}>{formatBdt(d.walletBalancePoisha)}</td>
                      <td className={moneyCls}>{formatBdt(d.pendingWithdrawalPoisha)}</td>
                      <td className={tdCls}>{d.code ? <code className="font-mono text-xs">{d.code}</code> : "—"}</td>
                      <td className={tdCls}>
                        {d.code ? (
                          <code className="break-all font-mono text-xs">{`${appBaseUrl}/?ref=${d.code}`}</code>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={tdCls}>
                        <PortalPinActions resellerId={d.resellerId} pinSet={portalPinStates.get(d.resellerId) ?? false} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile card list (under md) — same rows, key fields stacked;
                code + share link sit in select-all blocks so they can be
                copied with one tap-and-hold. */}
            <div className="space-y-3 md:hidden">
              {dashboards.map((d) => (
                <article key={d.resellerId} className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate font-medium leading-snug text-text-main">{d.name}</span>
                      <span className="mt-0.5 block font-mono text-small tabular-nums text-text-muted">{d.phoneMasked}</span>
                    </span>
                    <Badge tone="brand">{d.tier}</Badge>
                  </div>
                  {d.nextTier ? (
                    <p className="mt-1 text-caption text-text-subtle">
                      ({interpolate(s.nextTier, { tier: d.nextTier, amount: formatBdt(d.toNextTierPoisha) })})
                    </p>
                  ) : null}
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-3">
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colCommission}</span>
                      <span className="font-mono font-semibold tabular-nums">{(d.commissionBps / 100).toFixed(1)}%</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colWallet}</span>
                      <span className="font-mono font-semibold tabular-nums">{formatBdt(d.walletBalancePoisha)}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colLifetimeSales}</span>
                      <span className="font-mono font-semibold tabular-nums">{formatBdt(d.lifetimeSalesPoisha)}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colLifetimeCommission}</span>
                      <span className="font-mono font-semibold tabular-nums">{formatBdt(d.lifetimeCommissionPoisha)}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colPendingWithdrawal}</span>
                      <span className="font-mono font-semibold tabular-nums">{formatBdt(d.pendingWithdrawalPoisha)}</span>
                    </span>
                  </div>
                  {d.code ? (
                    <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
                      <div>
                        <span className="block text-caption text-text-subtle">{s.colReferralCode}</span>
                        <code className="mt-1 block select-all break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-xs text-text-main">{d.code}</code>
                      </div>
                      <div>
                        <span className="block text-caption text-text-subtle">{s.colShareLink}</span>
                        <code className="mt-1 block select-all break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-xs text-text-main">{`${appBaseUrl}/?ref=${d.code}`}</code>
                      </div>
                    </div>
                  ) : null}
                  <div className="mt-3 border-t border-border/60 pt-3">
                    <span className="mb-2 block text-caption text-text-subtle">{s.colPortalPin}</span>
                    <PortalPinActions resellerId={d.resellerId} pinSet={portalPinStates.get(d.resellerId) ?? false} />
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-main">{s.priceListTitle}</h2>
        <ul className="space-y-1.5">
          {priceEntries.map((e) => {
            const m = computeMargin(e);
            return (
              <li key={e.variantId} className="rounded-xl border border-border/60 bg-card px-3 py-2 text-small shadow-xs">
                {interpolate(s.priceEntry, { name: e.productName, sku: e.sku, base: formatBdt(e.basePricePoisha), price: formatBdt(e.resellerPricePoisha), margin: m.ok ? formatBdt(m.marginPoisha) : (m.error ?? "") })}
              </li>
            );
          })}
        </ul>
        <p className="text-small text-text-muted">{interpolate(s.pendingWithdrawals, { count: withdrawals.filter((w) => w.status === "PENDING").length })}</p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-main">{s.payoutTitle}</h2>
        <p className="max-w-3xl text-small text-text-muted">{s.payoutDesc}</p>
        {payoutRequests.length === 0 ? (
          <p className="text-small text-text-muted">{s.noPayouts}</p>
        ) : (
          <>
            {/* Desktop table — hidden under md (card list below takes over). */}
            <div className="hidden overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs md:block">
              <table className="w-full min-w-[880px] border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-surface-2/80">
                    <th scope="col" className={thCls}>{s.colRequested}</th>
                    <th scope="col" className={thCls}>{s.colReseller}</th>
                    <th scope="col" className={thCls}>{s.colAmount}</th>
                    <th scope="col" className={thCls}>{s.colMethod}</th>
                    <th scope="col" className={thCls}>{s.colAccountNote}</th>
                    <th scope="col" className={thCls}>{s.colStatus}</th>
                    <th scope="col" className={thCls}>{s.colDecidedBy}</th>
                    <th scope="col" className={thCls}>{s.colActions}</th>
                  </tr>
                </thead>
                <tbody>
                  {payoutRequests.map((r) => (
                    <tr key={r.id} className="border-t border-border/60 align-top transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60">
                      <td className={`${tdCls} whitespace-nowrap`}>{dateFmt(r.createdAt)}</td>
                      <td className={tdCls}>
                        <span className="font-medium">{r.resellerName}</span>{" "}
                        <span className="font-mono text-small tabular-nums text-text-muted">({r.resellerPhoneMasked})</span>
                      </td>
                      <td className={`${moneyCls} font-semibold`}>{formatBdt(r.amountPoisha)}</td>
                      <td className={tdCls}>{r.method}</td>
                      <td className={`${tdCls} text-text-muted`}>{r.accountNote}</td>
                      <td className={tdCls}><Badge tone={payoutTone(r.status)}>{r.status}</Badge></td>
                      <td className={`${tdCls} text-text-muted`}>{r.decidedById ?? "—"}</td>
                      <td className={tdCls}><PayoutActions payoutId={r.id} status={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile card list (under md) — same requests, actions kept. */}
            <div className="space-y-3 md:hidden">
              {payoutRequests.map((r) => (
                <article key={r.id} className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate font-medium leading-snug text-text-main">{r.resellerName}</span>
                      <span className="mt-0.5 block font-mono text-small tabular-nums text-text-muted">{r.resellerPhoneMasked}</span>
                    </span>
                    <Badge tone={payoutTone(r.status)}>{r.status}</Badge>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-3">
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colAmount}</span>
                      <span className="font-mono font-semibold tabular-nums">{formatBdt(r.amountPoisha)}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colMethod}</span>
                      <span className="font-medium">{r.method}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colRequested}</span>
                      <span className="font-medium">{dateFmt(r.createdAt)}</span>
                    </span>
                    <span>
                      <span className="block text-caption text-text-subtle">{s.colDecidedBy}</span>
                      <span className="font-medium">{r.decidedById ?? "—"}</span>
                    </span>
                  </div>
                  {r.accountNote ? (
                    <p className="mt-2 text-small text-text-muted">
                      <span className="text-text-subtle">{s.colAccountNote}: </span>
                      {r.accountNote}
                    </p>
                  ) : null}
                  <div className="mt-3 border-t border-border/60 pt-3">
                    <PayoutActions payoutId={r.id} status={r.status} />
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <RevokeResellerSessions />
    </main>
  );
}
