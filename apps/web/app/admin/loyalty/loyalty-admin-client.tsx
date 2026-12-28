"use client";

/**
 * Loyalty / referral / affiliate admin — interactive sections.
 * Data arrives server-rendered from loadLoyaltyAdminData (page.tsx);
 * every mutation POSTs/PATCHes the Phase 2 admin APIs and refreshes.
 * Mutations render only for loyalty.manage holders (the APIs enforce
 * it regardless). All controls are ≥44px (h-11) and tables scroll
 * horizontally on small screens instead of overflowing the page.
 */
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatPoisha } from "@/components/ui/money";
import { LOYALTY_STRINGS } from "./strings";
import type {
  AffiliateRow,
  LoyaltyAdminData,
  ReferralRow,
} from "./server-data";

const inputCls =
  "mt-1 block h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-text-main shadow-xs outline-none transition focus:border-ring";
const labelCls = "block text-sm font-medium text-text-main";
const btnCls =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-card px-3 text-sm font-semibold text-text-main shadow-xs transition hover:bg-surface-2 disabled:cursor-wait disabled:opacity-60";
const primaryBtnCls =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-primary-strong px-4 text-sm font-semibold text-white shadow-xs transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60";
const dangerBtnCls =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-rose-300 bg-card px-3 text-sm font-semibold text-rose-700 shadow-xs transition hover:bg-rose-50 disabled:cursor-wait disabled:opacity-60 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950";
const thCls = "whitespace-nowrap px-3 py-3 text-left text-xs font-semibold text-text-muted";
const tdCls = "whitespace-nowrap px-3 py-3 text-sm text-text-main";
const numCls = `${tdCls} text-right tabular-nums`;

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  switch (status) {
    case "ACTIVE":
    case "REWARDED":
    case "PAID":
    case "APPROVED":
      return "success";
    case "PENDING":
    case "QUALIFIED":
    case "PAYABLE":
      return "warning";
    case "REJECTED":
    case "VOID":
    case "SUSPENDED":
      return "danger";
    default:
      return "neutral";
  }
}

function fmtDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "—";
}

export default function LoyaltyAdminClient({
  data,
  canManage,
}: {
  data: LoyaltyAdminData;
  canManage: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function call(key: string, url: string, method: string, body: unknown) {
    setBusy(key);
    setError(null);
    setDone(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        setError(apiErrorText(json.error, locale, s.actionFailed));
        return false;
      }
      setDone(s.actionDone);
      router.refresh();
      return true;
    } catch {
      setError(s.actionFailed);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const cfg = data.config;
  return (
    <div className="space-y-6">
      <Card
        className={
          data.flagOn
            ? "border-emerald-300 bg-emerald-50 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100"
            : "border-amber-300 bg-amber-50 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
        }
      >
        {data.flagOn ? s.flagOn : s.flagOff}
        {!canManage ? <span className="mt-1 block">{s.readOnlyNote}</span> : null}
      </Card>

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-100">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100">
          {done}
        </p>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold text-text-main">{s.configTitle}</h2>
          <Link href="/admin/settings/programme" className={btnCls}>
            {s.configEdit}
          </Link>
        </div>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-text-muted">
          <li>
            {interpolate(s.configEarn, {
              pct: (cfg.loyalty.earnBps / 100).toFixed(2),
              hold: cfg.loyalty.holdDays,
              expiry: cfg.loyalty.expiryDays,
            })}
          </li>
          <li>
            {interpolate(s.configRedeem, {
              value: formatPoisha(cfg.loyalty.redeemPoishaPerPoint),
              pct: (cfg.loyalty.maxRedeemBps / 100).toFixed(0),
              min: cfg.loyalty.minRedeemPoints,
            })}
          </li>
          <li>
            {interpolate(s.configReferral, {
              referrer: cfg.referral.referrerRewardPoints,
              referee: cfg.referral.refereeRewardPoints,
              minOrder: formatPoisha(cfg.referral.minOrderPoisha),
              cap: cfg.referral.monthlyCap,
              hold: cfg.referral.holdDays,
            })}
          </li>
          <li>
            {interpolate(s.configAffiliate, {
              pct: (cfg.affiliate.defaultCommissionBps / 100).toFixed(2),
              window: cfg.affiliate.windowDays,
              ret: cfg.affiliate.returnWindowDays,
              minPayout: formatPoisha(cfg.affiliate.minPayoutPoisha),
            })}
          </li>
          <li>
            {interpolate(s.configBasis, {
              basis: cfg.creditBasis,
              stacking: `${cfg.stackingPolicy} / ${cfg.channelStackingPolicy}`,
            })}
          </li>
        </ul>
      </Card>

      <MembersSection data={data} canManage={canManage} busy={busy} call={call} />
      <ReferralsSection data={data} canManage={canManage} busy={busy} call={call} />
      <AffiliatesSection data={data} canManage={canManage} busy={busy} call={call} />
      <PayoutsSection data={data} canManage={canManage} busy={busy} call={call} />
      <CommissionsSection data={data} canManage={canManage} busy={busy} call={call} />
    </div>
  );
}

type CallFn = (key: string, url: string, method: string, body: unknown) => Promise<boolean>;
interface SectionProps {
  data: LoyaltyAdminData;
  canManage: boolean;
  busy: string | null;
  call: CallFn;
}

function MembersSection({ data, canManage, busy, call }: SectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [customerId, setCustomerId] = useState("");
  const [points, setPoints] = useState("");
  const [reason, setReason] = useState("");
  // One idempotency key per intended adjustment: a retry after a
  // network failure replays safely; a new adjustment gets a new key.
  const idempotencyKey = useRef<string>("");
  if (!idempotencyKey.current) {
    idempotencyKey.current = `adj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  return (
    <section aria-label={s.membersTitle}>
      <h2 className="mb-2 font-semibold text-text-main">{s.membersTitle}</h2>
      {data.totalMembers > data.members.length ? (
        <p className="mb-2 text-sm text-text-muted">
          {interpolate(s.membersTruncated, { shown: data.members.length, total: data.totalMembers })}
        </p>
      ) : null}
      {data.members.length === 0 ? (
        <Card><p className="text-sm text-text-muted">{s.membersEmpty}</p></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="min-w-full">
            <thead>
              <tr>
                <th className={thCls}>{s.colName}</th>
                <th className={thCls}>{s.colPhone}</th>
                <th className={`${thCls} text-right`}>{s.colAvailable}</th>
                <th className={`${thCls} text-right`}>{s.colHeld}</th>
                <th className={`${thCls} text-right`}>{s.colLifetime}</th>
                <th className={thCls}>{s.colTier}</th>
                <th className={`${thCls} text-right`}>{s.colRedeemValue}</th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.customerId} className="border-t border-border">
                  <td className={tdCls}>{m.name}</td>
                  <td className={tdCls}>{m.phone || "—"}</td>
                  <td className={numCls}>{m.available}</td>
                  <td className={numCls}>{m.held}</td>
                  <td className={numCls}>{m.lifetime}</td>
                  <td className={tdCls}>
                    <Badge>{locale === "en" ? m.tierLabelEn : m.tierLabelBn}</Badge>
                  </td>
                  <td className={numCls}>{formatPoisha(m.redeemValuePoisha)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && data.members.length > 0 ? (
        <Card className="mt-4">
          <h3 className="font-semibold text-text-main">{s.adjustTitle}</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className={labelCls}>
              {s.adjustMember}
              <select className={inputCls} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">{s.selectPlaceholder}</option>
                {data.members.map((m) => (
                  <option key={m.customerId} value={m.customerId}>
                    {m.name} ({m.available})
                  </option>
                ))}
              </select>
            </label>
            <label className={labelCls}>
              {s.adjustPoints}
              <input className={inputCls} type="number" step={1} value={points} onChange={(e) => setPoints(e.target.value)} />
            </label>
            <label className={`${labelCls} sm:col-span-2`}>
              {s.adjustReason}
              <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <button
            type="button"
            className={`${primaryBtnCls} mt-3`}
            disabled={busy !== null || !customerId || !points || reason.trim().length < 3}
            onClick={async () => {
              const ok = await call("adjust", "/api/v1/admin/loyalty", "POST", {
                customerId,
                points: Number(points),
                reason: reason.trim(),
                idempotencyKey: idempotencyKey.current,
              });
              if (ok) {
                idempotencyKey.current = `adj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                setPoints("");
                setReason("");
              }
            }}
          >
            {busy === "adjust" ? s.working : s.adjustSubmit}
          </button>
        </Card>
      ) : null}
    </section>
  );
}

function fraudLabels(r: ReferralRow, s: ReturnType<typeof pick<typeof LOYALTY_STRINGS.bn>>): string[] {
  const labels: string[] = [];
  if (r.fraud.samePhone) labels.push(s.fraudSamePhone);
  if (r.fraud.refereeDeliveredBeforeBinding) labels.push(s.fraudOldCustomer);
  if (r.fraud.velocityDayExceeded)
    labels.push(interpolate(s.fraudVelocityDay, { n: r.fraud.referrerBindings24h }));
  if (r.fraud.velocityMonthExceeded)
    labels.push(interpolate(s.fraudVelocityMonth, { n: r.fraud.referrerBindings30d }));
  if (r.fraud.monthlyCapReached)
    labels.push(interpolate(s.fraudCap, { n: r.fraud.referrerRewardedThisMonth }));
  return labels;
}

function ReferralsSection({ data, canManage, busy, call }: SectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [voidId, setVoidId] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const voidable = data.referrals.filter((r) => ["PENDING", "QUALIFIED", "REWARDED"].includes(r.status));

  return (
    <section aria-label={s.referralsTitle}>
      <h2 className="mb-2 font-semibold text-text-main">{s.referralsTitle}</h2>
      {data.referrals.length === 0 ? (
        <Card><p className="text-sm text-text-muted">{s.referralsEmpty}</p></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="min-w-full">
            <thead>
              <tr>
                <th className={thCls}>{s.colCode}</th>
                <th className={thCls}>{s.colReferrer}</th>
                <th className={thCls}>{s.colReferee}</th>
                <th className={thCls}>{s.colStatus}</th>
                <th className={`${thCls} text-right`}>{s.colReward}</th>
                <th className={thCls}>{s.colOrder}</th>
                <th className={thCls}>{s.colHold}</th>
                <th className={thCls}>{s.colFraud}</th>
              </tr>
            </thead>
            <tbody>
              {data.referrals.map((r) => {
                const fraud = fraudLabels(r, s);
                return (
                  <tr key={r.id} className="border-t border-border">
                    <td className={tdCls}>{r.code}</td>
                    <td className={tdCls}>{r.referrerName}<span className="block text-xs text-text-muted">{r.referrerPhone}</span></td>
                    <td className={tdCls}>{r.refereeName}<span className="block text-xs text-text-muted">{r.refereePhone}</span></td>
                    <td className={tdCls}>
                      <Badge tone={statusTone(r.status)}>{r.status}</Badge>
                      {r.voidReason ? <span className="block max-w-48 whitespace-normal text-xs text-text-muted">{r.voidReason}</span> : null}
                    </td>
                    <td className={numCls}>
                      {r.referrerRewardPoints} / {r.refereeRewardPoints}
                      {r.clawedPoints > 0 ? (
                        <span className="block text-xs text-rose-600 dark:text-rose-400">
                          {interpolate(s.clawed, { n: r.clawedPoints })}
                        </span>
                      ) : null}
                    </td>
                    <td className={tdCls}>{r.qualifyingOrderNo ?? "—"}{r.qualifyingOrderStatus ? ` (${r.qualifyingOrderStatus})` : ""}</td>
                    <td className={tdCls}>{fmtDate(r.holdUntil)}</td>
                    <td className={tdCls}>
                      {fraud.length ? (
                        <span className="flex max-w-56 flex-wrap gap-1">
                          {fraud.map((f) => (
                            <Badge key={f} tone="danger">{f}</Badge>
                          ))}
                        </span>
                      ) : (
                        s.fraudNone
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {canManage && voidable.length > 0 ? (
        <Card className="mt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelCls}>
              {s.referralsTitle}
              <select className={inputCls} value={voidId} onChange={(e) => setVoidId(e.target.value)}>
                <option value="">{s.selectPlaceholder}</option>
                {voidable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} — {r.referrerName} → {r.refereeName} ({r.status})
                  </option>
                ))}
              </select>
            </label>
            <label className={labelCls}>
              {s.voidReasonLabel}
              <input className={inputCls} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            </label>
          </div>
          <button
            type="button"
            className={`${dangerBtnCls} mt-3`}
            disabled={busy !== null || !voidId || voidReason.trim().length < 3}
            onClick={async () => {
              const ok = await call("referral-void", "/api/v1/admin/referrals", "POST", {
                referralId: voidId,
                reason: voidReason.trim(),
              });
              if (ok) {
                setVoidId("");
                setVoidReason("");
              }
            }}
          >
            {busy === "referral-void" ? s.working : s.voidSubmit}
          </button>
        </Card>
      ) : null}
    </section>
  );
}

function AffiliatesSection({ data, canManage, busy, call }: SectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState<AffiliateRow | null>(null);

  async function partnerAction(a: AffiliateRow, action: string) {
    await call(`aff-${a.id}-${action}`, `/api/v1/admin/affiliates/${a.id}`, "PATCH", {
      action,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
  }

  return (
    <section aria-label={s.affiliatesTitle}>
      <h2 className="mb-2 font-semibold text-text-main">{s.affiliatesTitle}</h2>
      {data.affiliates.length === 0 ? (
        <Card><p className="text-sm text-text-muted">{s.affiliatesEmpty}</p></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="min-w-full">
            <thead>
              <tr>
                <th className={thCls}>{s.colPartner}</th>
                <th className={thCls}>{s.colStatus}</th>
                <th className={`${thCls} text-right`}>{s.colRate}</th>
                <th className={`${thCls} text-right`}>{s.colClicks}</th>
                <th className={`${thCls} text-right`}>{s.colOrders}</th>
                <th className={`${thCls} text-right`}>{s.colBase}</th>
                <th className={`${thCls} text-right`}>{s.colPending}</th>
                <th className={`${thCls} text-right`}>{s.colPayable}</th>
                <th className={`${thCls} text-right`}>{s.colPaid}</th>
                <th className={`${thCls} text-right`}>{s.colAdjustments}</th>
                {canManage ? <th className={thCls}>{s.colActions}</th> : null}
              </tr>
            </thead>
            <tbody>
              {data.affiliates.map((a) => (
                <tr key={a.id} className="border-t border-border align-top">
                  <td className={tdCls}>
                    {a.name}
                    <span className="block text-xs text-text-muted">
                      {a.code}{a.slug ? ` · ${a.slug}` : ""} · {a.phone}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {a.portalPinSet ? s.pinSet : s.pinNotSet}
                      {a.payoutMethod ? ` · ${a.payoutMethod}` : ""}
                      {a.deletedAt ? ` · ${s.deleted}` : ""}
                    </span>
                    {a.applicationNote ? (
                      <span className="block max-w-56 whitespace-normal text-xs text-text-muted">{a.applicationNote}</span>
                    ) : null}
                    {a.rejectionReason ? (
                      <span className="block max-w-56 whitespace-normal text-xs text-rose-600 dark:text-rose-400">{a.rejectionReason}</span>
                    ) : null}
                  </td>
                  <td className={tdCls}><Badge tone={statusTone(a.status)}>{a.status}</Badge></td>
                  <td className={numCls}>{(a.commissionBps / 100).toFixed(2)}%</td>
                  <td className={numCls}>{a.clicks} / {a.convertedClicks}</td>
                  <td className={numCls}>{a.commissionOrders}</td>
                  <td className={numCls}>{formatPoisha(a.basePoisha)}</td>
                  <td className={numCls}>{formatPoisha(a.pendingPoisha)}</td>
                  <td className={numCls}>{formatPoisha(a.payablePoisha)}</td>
                  <td className={numCls}>{formatPoisha(a.paidPoisha)}</td>
                  <td className={numCls}>{formatPoisha(a.adjustmentsPoisha)}</td>
                  {canManage ? (
                    <td className={tdCls}>
                      <span className="flex max-w-72 flex-wrap gap-1.5">
                        {a.status === "PENDING" && !a.deletedAt ? (
                          <>
                            <button type="button" className={btnCls} disabled={busy !== null} onClick={() => partnerAction(a, "APPROVE")}>{s.actionApprove}</button>
                            <button type="button" className={dangerBtnCls} disabled={busy !== null} onClick={() => partnerAction(a, "REJECT")}>{s.actionReject}</button>
                          </>
                        ) : null}
                        {a.status === "ACTIVE" && !a.deletedAt ? (
                          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => partnerAction(a, "SUSPEND")}>{s.actionSuspend}</button>
                        ) : null}
                        {["SUSPENDED", "REJECTED", "DISABLED"].includes(a.status) && !a.deletedAt ? (
                          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => partnerAction(a, "ACTIVATE")}>{s.actionActivate}</button>
                        ) : null}
                        {!a.deletedAt && a.status !== "DISABLED" ? (
                          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => partnerAction(a, "DISABLE")}>{s.actionDisable}</button>
                        ) : null}
                        {!a.deletedAt ? (
                          <button type="button" className={dangerBtnCls} disabled={busy !== null} onClick={() => partnerAction(a, "DELETE")}>{s.actionDelete}</button>
                        ) : (
                          <button type="button" className={btnCls} disabled={busy !== null} onClick={() => partnerAction(a, "RESTORE")}>{s.actionRestore}</button>
                        )}
                        <button type="button" className={btnCls} disabled={busy !== null} onClick={() => setEditing(a)}>{s.actionEdit}</button>
                        {!a.deletedAt && a.payablePoisha > 0 ? (
                          <button
                            type="button"
                            className={btnCls}
                            disabled={busy !== null}
                            onClick={() =>
                              call(`payout-create-${a.id}`, "/api/v1/admin/affiliates/payouts", "POST", {
                                action: "CREATE",
                                partnerId: a.id,
                                // A typed reason doubles as the
                                // below-minimum override note.
                                ...(reason.trim().length >= 3
                                  ? { allowBelowMinimum: true, note: reason.trim() }
                                  : {}),
                              })
                            }
                          >
                            {s.actionPayout}
                          </button>
                        ) : null}
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage ? (
        <>
          <label className={`${labelCls} mt-3 max-w-xl`}>
            {s.actionReason}
            <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {editing ? (
            <AffiliateEditCard
              key={editing.id}
              partner={editing}
              busy={busy}
              call={call}
              onClose={() => setEditing(null)}
            />
          ) : null}
          <AffiliateCreateCard busy={busy} call={call} />
        </>
      ) : null}
    </section>
  );
}

function AffiliateCreateCard({ busy, call }: { busy: string | null; call: CallFn }) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [form, setForm] = useState({
    name: "", phone: "", email: "", code: "", slug: "", rate: "0",
    status: "PENDING", payoutMethod: "", payoutAccountNote: "", applicationNote: "",
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Card className="mt-4">
      <h3 className="font-semibold text-text-main">{s.createTitle}</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelCls}>{s.fName}<input className={inputCls} value={form.name} onChange={set("name")} /></label>
        <label className={labelCls}>{s.fPhone}<input className={inputCls} value={form.phone} onChange={set("phone")} /></label>
        <label className={labelCls}>{s.fEmail}<input className={inputCls} type="email" value={form.email} onChange={set("email")} /></label>
        <label className={labelCls}>{s.fCode}<input className={inputCls} value={form.code} onChange={set("code")} /></label>
        <label className={labelCls}>{s.fSlug}<input className={inputCls} value={form.slug} onChange={set("slug")} /></label>
        <label className={labelCls}>{s.fRate}<input className={inputCls} type="number" step="0.01" min="0" max="50" value={form.rate} onChange={set("rate")} /></label>
        <label className={labelCls}>
          {s.fStatus}
          <select className={inputCls} value={form.status} onChange={set("status")}>
            <option value="PENDING">{locale === "bn" ? "অপেক্ষমাণ" : "Pending"}</option>
            <option value="ACTIVE">{locale === "bn" ? "সক্রিয়" : "Active"}</option>
          </select>
        </label>
        <label className={labelCls}>{s.fPayoutMethod}<input className={inputCls} value={form.payoutMethod} onChange={set("payoutMethod")} /></label>
        <label className={labelCls}>{s.fPayoutAccount}<input className={inputCls} value={form.payoutAccountNote} onChange={set("payoutAccountNote")} /></label>
        <label className={`${labelCls} sm:col-span-2 lg:col-span-3`}>{s.fApplicationNote}<input className={inputCls} value={form.applicationNote} onChange={set("applicationNote")} /></label>
      </div>
      <button
        type="button"
        className={`${primaryBtnCls} mt-3`}
        disabled={busy !== null || !form.name || !form.phone || !form.code}
        onClick={async () => {
          const ok = await call("aff-create", "/api/v1/admin/affiliates", "POST", {
            name: form.name.trim(),
            phone: form.phone.trim(),
            email: form.email.trim() || null,
            code: form.code.trim(),
            slug: form.slug.trim() || null,
            commissionBps: Math.round(Number(form.rate || 0) * 100),
            status: form.status,
            payoutMethod: form.payoutMethod.trim() || null,
            payoutAccountNote: form.payoutAccountNote.trim() || null,
            applicationNote: form.applicationNote.trim() || null,
          });
          if (ok) setForm({ name: "", phone: "", email: "", code: "", slug: "", rate: "0", status: "PENDING", payoutMethod: "", payoutAccountNote: "", applicationNote: "" });
        }}
      >
        {busy === "aff-create" ? s.working : s.createSubmit}
      </button>
    </Card>
  );
}

function AffiliateEditCard({
  partner,
  busy,
  call,
  onClose,
}: {
  partner: AffiliateRow;
  busy: string | null;
  call: CallFn;
  onClose: () => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [form, setForm] = useState({
    name: partner.name,
    email: partner.email ?? "",
    code: partner.code,
    slug: partner.slug ?? "",
    payoutMethod: partner.payoutMethod ?? "",
    payoutAccountNote: partner.payoutAccountNote ?? "",
  });
  const [rate, setRate] = useState(String(partner.commissionBps / 100));
  const [rateReason, setRateReason] = useState("");
  const [pin, setPin] = useState("");
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const url = `/api/v1/admin/affiliates/${partner.id}`;

  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold text-text-main">
          {interpolate(s.editTitle, { name: partner.name })}
        </h3>
        <button type="button" className={btnCls} onClick={onClose}>✕</button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelCls}>{s.fName}<input className={inputCls} value={form.name} onChange={set("name")} /></label>
        <label className={labelCls}>{s.fEmail}<input className={inputCls} type="email" value={form.email} onChange={set("email")} /></label>
        <label className={labelCls}>{s.fCode}<input className={inputCls} value={form.code} onChange={set("code")} /></label>
        <label className={labelCls}>{s.fSlug}<input className={inputCls} value={form.slug} onChange={set("slug")} /></label>
        <label className={labelCls}>{s.fPayoutMethod}<input className={inputCls} value={form.payoutMethod} onChange={set("payoutMethod")} /></label>
        <label className={labelCls}>{s.fPayoutAccount}<input className={inputCls} value={form.payoutAccountNote} onChange={set("payoutAccountNote")} /></label>
      </div>
      <button
        type="button"
        className={`${primaryBtnCls} mt-3`}
        disabled={busy !== null}
        onClick={() =>
          call(`aff-edit-${partner.id}`, url, "PATCH", {
            action: "UPDATE_PROFILE",
            name: form.name.trim(),
            email: form.email.trim() || null,
            code: form.code.trim(),
            slug: form.slug.trim() || null,
            payoutMethod: form.payoutMethod.trim() || null,
            payoutAccountNote: form.payoutAccountNote.trim() || null,
          })
        }
      >
        {busy === `aff-edit-${partner.id}` ? s.working : s.saveProfile}
      </button>

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <label className={labelCls}>{s.fRate}<input className={inputCls} type="number" step="0.01" min="0" max="50" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
        <label className={`${labelCls} sm:col-span-2`}>{s.rateReason}<input className={inputCls} value={rateReason} onChange={(e) => setRateReason(e.target.value)} /></label>
      </div>
      <button
        type="button"
        className={`${btnCls} mt-3`}
        disabled={busy !== null || rateReason.trim().length < 3}
        onClick={() =>
          call(`aff-rate-${partner.id}`, url, "PATCH", {
            action: "SET_RATE",
            commissionBps: Math.round(Number(rate || 0) * 100),
            reason: rateReason.trim(),
          })
        }
      >
        {busy === `aff-rate-${partner.id}` ? s.working : s.setRate}
      </button>

      <div className="mt-5 max-w-sm">
        <label className={labelCls}>
          {s.setPin}
          <input
            className={inputCls}
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
        </label>
        <p className="mt-1 text-xs text-text-muted">{s.pinNote}</p>
        <button
          type="button"
          className={`${btnCls} mt-2`}
          disabled={busy !== null || !/^\d{4,8}$/.test(pin)}
          onClick={async () => {
            const ok = await call(`aff-pin-${partner.id}`, url, "PATCH", { action: "SET_PIN", pin });
            if (ok) setPin("");
          }}
        >
          {busy === `aff-pin-${partner.id}` ? s.working : s.setPinSubmit}
        </button>
      </div>
    </Card>
  );
}

function PayoutsSection({ data, canManage, busy, call }: SectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  return (
    <section aria-label={s.payoutsTitle}>
      <h2 className="mb-2 font-semibold text-text-main">{s.payoutsTitle}</h2>
      <p className="mb-2 text-sm text-text-muted">{s.payoutNote}</p>
      {data.payouts.length === 0 ? (
        <Card><p className="text-sm text-text-muted">{s.payoutsEmpty}</p></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="min-w-full">
            <thead>
              <tr>
                <th className={thCls}>{s.colPartner}</th>
                <th className={`${thCls} text-right`}>{s.colAmount}</th>
                <th className={thCls}>{s.colMethod}</th>
                <th className={thCls}>{s.colAccount}</th>
                <th className={thCls}>{s.colStatus}</th>
                <th className={`${thCls} text-right`}>{s.colCommissions}</th>
                <th className={thCls}>{s.colDate}</th>
                {canManage ? <th className={thCls}>{s.colActions}</th> : null}
              </tr>
            </thead>
            <tbody>
              {data.payouts.map((p) => (
                <tr key={p.id} className="border-t border-border align-top">
                  <td className={tdCls}>{p.partnerName}</td>
                  <td className={numCls}>{formatPoisha(p.amountPoisha)}</td>
                  <td className={tdCls}>{p.method}</td>
                  <td className={tdCls}>{p.accountNote ?? "—"}</td>
                  <td className={tdCls}><Badge tone={statusTone(p.status)}>{p.status}</Badge></td>
                  <td className={numCls}>{p.commissionCount}</td>
                  <td className={tdCls}>{fmtDate(p.paidAt ?? p.decidedAt ?? p.createdAt)}</td>
                  {canManage ? (
                    <td className={tdCls}>
                      <span className="flex max-w-72 flex-wrap gap-1.5">
                        {p.status === "PENDING" ? (
                          <button type="button" className={btnCls} disabled={busy !== null}
                            onClick={() => call(`payout-approve-${p.id}`, "/api/v1/admin/affiliates/payouts", "POST", { action: "APPROVE", payoutId: p.id })}>
                            {s.payoutApprove}
                          </button>
                        ) : null}
                        {p.status === "APPROVED" ? (
                          <button type="button" className={primaryBtnCls} disabled={busy !== null}
                            onClick={() => call(`payout-paid-${p.id}`, "/api/v1/admin/affiliates/payouts", "POST", { action: "MARK_PAID", payoutId: p.id })}>
                            {s.payoutMarkPaid}
                          </button>
                        ) : null}
                        {["PENDING", "APPROVED"].includes(p.status) ? (
                          <button type="button" className={dangerBtnCls} disabled={busy !== null}
                            onClick={() => call(`payout-reject-${p.id}`, "/api/v1/admin/affiliates/payouts", "POST", { action: "REJECT", payoutId: p.id })}>
                            {s.payoutReject}
                          </button>
                        ) : null}
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CommissionsSection({ data, canManage, busy, call }: SectionProps) {
  const { locale } = useLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const [commissionId, setCommissionId] = useState("");
  const [amountTaka, setAmountTaka] = useState("");
  const [reason, setReason] = useState("");
  const idempotencyKey = useRef<string>("");
  if (!idempotencyKey.current) {
    idempotencyKey.current = `ovr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const actionable = data.commissions.filter((c) => c.status !== "VOID");

  return (
    <section aria-label={s.commissionsTitle}>
      <h2 className="mb-2 font-semibold text-text-main">{s.commissionsTitle}</h2>
      {data.commissions.length === 0 ? (
        <Card><p className="text-sm text-text-muted">{s.commissionsEmpty}</p></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="min-w-full">
            <thead>
              <tr>
                <th className={thCls}>{s.colPartner}</th>
                <th className={thCls}>{s.colOrder}</th>
                <th className={`${thCls} text-right`}>{s.colBase}</th>
                <th className={`${thCls} text-right`}>{s.colRate}</th>
                <th className={`${thCls} text-right`}>{s.colAmount}</th>
                <th className={`${thCls} text-right`}>{s.colAdjustments}</th>
                <th className={`${thCls} text-right`}>{s.colNet}</th>
                <th className={thCls}>{s.colStatus}</th>
                <th className={thCls}>{s.colDate}</th>
              </tr>
            </thead>
            <tbody>
              {data.commissions.map((c) => (
                <tr key={c.id} className="border-t border-border">
                  <td className={tdCls}>{c.partnerName}</td>
                  <td className={tdCls}>{c.orderNo ?? c.orderId}</td>
                  <td className={numCls}>{formatPoisha(c.basePoisha)}</td>
                  <td className={numCls}>{c.commissionBps === null ? "—" : `${(c.commissionBps / 100).toFixed(2)}%`}</td>
                  <td className={numCls}>{formatPoisha(c.amountPoisha)}</td>
                  <td className={numCls}>{formatPoisha(c.adjustmentPoisha)}</td>
                  <td className={numCls}>{formatPoisha(c.netPoisha)}</td>
                  <td className={tdCls}><Badge tone={statusTone(c.status)}>{c.status}</Badge></td>
                  <td className={tdCls}>{fmtDate(c.paidAt ?? c.payableAt ?? c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && actionable.length > 0 ? (
        <Card className="mt-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className={labelCls}>
              {s.commissionsTitle}
              <select className={inputCls} value={commissionId} onChange={(e) => setCommissionId(e.target.value)}>
                <option value="">{s.selectPlaceholder}</option>
                {actionable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.partnerName} · {c.orderNo ?? c.orderId} · {formatPoisha(c.netPoisha)} ({c.status})
                  </option>
                ))}
              </select>
            </label>
            <label className={labelCls}>
              {s.overrideAmount}
              <input className={inputCls} type="number" step="0.01" min="0" value={amountTaka} onChange={(e) => setAmountTaka(e.target.value)} />
            </label>
            <label className={labelCls}>
              {s.overrideReason}
              <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryBtnCls}
              disabled={busy !== null || !commissionId || amountTaka === "" || reason.trim().length < 3}
              onClick={async () => {
                const ok = await call("commission-override", "/api/v1/admin/affiliates/commissions", "POST", {
                  commissionId,
                  action: "OVERRIDE",
                  overrideNetPoisha: Math.round(Number(amountTaka) * 100),
                  reason: reason.trim(),
                  idempotencyKey: idempotencyKey.current,
                });
                if (ok) {
                  idempotencyKey.current = `ovr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                  setAmountTaka("");
                  setReason("");
                }
              }}
            >
              {busy === "commission-override" ? s.working : s.commissionOverride}
            </button>
            <button
              type="button"
              className={dangerBtnCls}
              disabled={busy !== null || !commissionId || reason.trim().length < 3}
              onClick={() =>
                call("commission-void", "/api/v1/admin/affiliates/commissions", "POST", {
                  commissionId,
                  action: "VOID",
                  reason: reason.trim(),
                })
              }
            >
              {busy === "commission-void" ? s.working : s.commissionVoid}
            </button>
          </div>
        </Card>
      ) : null}
    </section>
  );
}
