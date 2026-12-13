"use client";

/**
 * EMI terms editor (Real EMI W1). One draft of the whole
 * payments.emi.config doc; the live preview prices it with the SAME
 * pure engine the storefront/checkout waves use
 * (src/payments/emi/engine.ts) — the numbers an admin sees here are
 * the numbers a customer will be quoted. Save is one audited PUT;
 * server validation problems are listed verbatim, nothing partially
 * saves. Rate fields are % (total over tenure), money fields taka;
 * the doc stores integer bps/poisha.
 */
import { useMemo, useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { SETTINGS_STRINGS } from "../strings";
import { EMI_STRINGS } from "./strings";
import { Card } from "@/components/ui/card";
import { formatPoisha } from "@/components/ui/money";
import { apiErrorText } from "@/admin/api-error";
import {
  EMI_TENURE_MONTHS,
  allPlans,
  cheapestMonthly,
  type EmiBank,
  type EmiBearer,
  type EmiConfig,
  type EmiTenureMonths,
} from "@/payments/emi/engine";

const inputCls =
  "mt-1 block w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-text-main shadow-xs focus:border-ring focus:outline-none";
const labelCls = "block text-xs font-semibold text-text-main";
const saveBtnCls =
  "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition hover:opacity-90 disabled:opacity-50";
const ghostBtnCls =
  "rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-text-main shadow-xs transition hover:bg-surface-2";

interface TenureDraft {
  offered: boolean;
  ratePct: string;
  bearer: EmiBearer;
}

interface OverrideDraft {
  bankId: string;
  months: EmiTenureMonths;
  ratePct: string;
  bearer: EmiBearer;
}

function bpsToPct(bps: number): string {
  return String(bps / 100);
}

function pctToBps(pct: string): number {
  const n = Number.parseFloat(pct);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function slugify(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 56) || "bank";
  let slug = base;
  let i = 2;
  while (taken.has(slug)) slug = `${base}-${i++}`;
  return slug;
}

export function EmiForm({ initial }: { initial: EmiConfig }) {
  const { locale } = useLocale();
  const s = pick(locale, EMI_STRINGS);
  const shared = pick(locale, SETTINGS_STRINGS);

  const [enabled, setEnabled] = useState(initial.enabled);
  const [minTaka, setMinTaka] = useState(String(initial.minOrderPoisha / 100));
  const [banks, setBanks] = useState<EmiBank[]>(initial.banks);
  const [tenures, setTenures] = useState<Record<number, TenureDraft>>(() => {
    const draft: Record<number, TenureDraft> = {};
    for (const months of EMI_TENURE_MONTHS) {
      const terms = initial.tenures.find((t) => t.months === months);
      draft[months] = terms
        ? { offered: true, ratePct: bpsToPct(terms.rateBps), bearer: terms.bearer }
        : { offered: false, ratePct: "0", bearer: "bank" };
    }
    return draft;
  });
  const [overrides, setOverrides] = useState<OverrideDraft[]>(
    initial.bankOverrides.map((o) => ({
      bankId: o.bankId,
      months: o.months,
      ratePct: bpsToPct(o.rateBps),
      bearer: o.bearer,
    })),
  );
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [previewTaka, setPreviewTaka] = useState("50000");
  const [previewBank, setPreviewBank] = useState<string>("");

  const draftConfig = useMemo<EmiConfig>(
    () => ({
      version: 2,
      enabled,
      gateway: "sslcommerz",
      minOrderPoisha: Math.max(0, Math.round((Number.parseFloat(minTaka) || 0) * 100)),
      banks,
      tenures: EMI_TENURE_MONTHS.filter((m) => tenures[m]?.offered).map((m) => ({
        months: m,
        rateBps: pctToBps(tenures[m]?.ratePct ?? "0"),
        bearer: tenures[m]?.bearer ?? "bank",
      })),
      bankOverrides: overrides.map((o) => ({
        bankId: o.bankId,
        months: o.months,
        rateBps: pctToBps(o.ratePct),
        bearer: o.bearer,
      })),
    }),
    [enabled, minTaka, banks, tenures, overrides],
  );

  // Preview prices the draft as if enabled — the admin is checking
  // terms, not the toggle.
  const previewPoisha = Math.round((Number.parseFloat(previewTaka) || 0) * 100);
  const previewConfig = useMemo(
    () => ({ ...draftConfig, enabled: true }),
    [draftConfig],
  );
  const previewPlans = allPlans(previewPoisha, previewConfig, previewBank || null);
  const previewCheapest = cheapestMonthly(previewPoisha, previewConfig, previewBank || null);

  const bearerOptions: Array<{ value: EmiBearer; label: string }> = [
    { value: "bank", label: s.bearerBank },
    { value: "merchant", label: s.bearerMerchant },
    { value: "customer", label: s.bearerCustomer },
  ];

  function setTenure(months: number, patch: Partial<TenureDraft>) {
    setTenures((prev) => ({ ...prev, [months]: { ...(prev[months] as TenureDraft), ...patch } }));
  }

  function setBank(index: number, patch: Partial<EmiBank>) {
    setBanks((prev) => prev.map((b, i) => (i === index ? { ...b, ...patch } : b)));
  }

  function addBank() {
    const taken = new Set(banks.map((b) => b.id));
    setBanks((prev) => [
      ...prev,
      { id: slugify(s.bankNewName, taken), name: s.bankNewName, enabled: true },
    ]);
  }

  function removeBank(index: number) {
    const removed = banks[index];
    setBanks((prev) => prev.filter((_, i) => i !== index));
    if (removed) {
      setOverrides((prev) => prev.filter((o) => o.bankId !== removed.id));
      if (previewBank === removed.id) setPreviewBank("");
    }
  }

  async function handleSave() {
    if (reason.trim() === "") {
      setStatus(shared.reasonRequired);
      setProblems([]);
      return;
    }
    setBusy(true);
    setStatus(null);
    setProblems([]);
    try {
      const res = await fetch("/api/v1/admin/payments/emi", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: draftConfig, reason: reason.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (!res.ok) {
        const details = data.error?.details;
        if (Array.isArray(details) && details.every((d) => typeof d === "string")) {
          setProblems(details as string[]);
          setStatus(s.problemsTitle);
        } else {
          setStatus(
            interpolate(s.saveFailed, {
              message: apiErrorText(data.error, locale, `HTTP ${res.status}`),
            }),
          );
        }
        return;
      }
      setStatus(s.saved);
      setReason("");
    } catch {
      setStatus(interpolate(s.saveFailed, { message: s.networkError }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-warning-solid/40 bg-warning-soft p-4 text-sm leading-relaxed text-text-main">
        {s.seedWarning}
      </div>

      <Card>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <label className="flex items-center gap-2 text-sm font-semibold text-text-main">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
            />
            {s.enabledLabel}
          </label>
          <div>
            <label className={labelCls}>
              {s.minLabel}
              <input
                type="number"
                min="0"
                value={minTaka}
                onChange={(e) => setMinTaka(e.target.value)}
                className={`${inputCls} w-40`}
              />
            </label>
            <p className="mt-1 text-xs text-text-muted">{s.minHint}</p>
          </div>
          <div>
            <p className={labelCls}>{s.gatewayLabel}</p>
            <p className="mt-2 text-sm text-text-muted">{s.gatewayValue}</p>
          </div>
        </div>
        <p className="mt-3 text-xs text-text-muted">{s.enabledHint}</p>
      </Card>

      <Card>
        <h2 className="text-lg font-bold text-text-main">{s.tenuresTitle}</h2>
        <p className="mt-1 text-sm text-text-muted">{s.tenuresDesc}</p>
        <div className="mt-4 space-y-3">
          {EMI_TENURE_MONTHS.map((months) => {
            const draft = tenures[months] as TenureDraft;
            return (
              <div
                key={months}
                className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-2xl border border-border/60 bg-card p-4"
              >
                <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-text-main">
                  <input
                    type="checkbox"
                    checked={draft.offered}
                    onChange={(e) => setTenure(months, { offered: e.target.checked })}
                    className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
                  />
                  {months} {s.monthsSuffix}
                </label>
                <label className={labelCls}>
                  {s.rateLabel}
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={draft.ratePct}
                    disabled={!draft.offered}
                    onChange={(e) => setTenure(months, { ratePct: e.target.value })}
                    className={`${inputCls} w-28 disabled:opacity-50`}
                  />
                </label>
                <label className={labelCls}>
                  {s.bearerLabel}
                  <select
                    value={draft.bearer}
                    disabled={!draft.offered}
                    onChange={(e) => setTenure(months, { bearer: e.target.value as EmiBearer })}
                    className={`${inputCls} disabled:opacity-50`}
                  >
                    {bearerOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <h2 className="text-lg font-bold text-text-main">{s.banksTitle}</h2>
        <p className="mt-1 text-sm text-text-muted">{s.banksDesc}</p>
        <div className="mt-4 space-y-3">
          {banks.map((bank, i) => (
            <div
              key={bank.id}
              className="flex flex-wrap items-end gap-x-4 gap-y-3 rounded-2xl border border-border/60 bg-card p-4"
            >
              <label className={`${labelCls} min-w-48 flex-1`}>
                {s.bankNameLabel}
                <input
                  type="text"
                  value={bank.name}
                  onChange={(e) => setBank(i, { name: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className={`${labelCls} min-w-48 flex-1`}>
                {s.bankNameBnLabel}
                <input
                  type="text"
                  value={bank.nameBn ?? ""}
                  onChange={(e) => setBank(i, { nameBn: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="flex min-h-[44px] items-center gap-2 text-sm font-medium text-text-main">
                <input
                  type="checkbox"
                  checked={bank.enabled}
                  onChange={(e) => setBank(i, { enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
                />
                {s.bankEnabledLabel}
              </label>
              <button type="button" className={ghostBtnCls} onClick={() => removeBank(i)}>
                {s.bankRemove}
              </button>
            </div>
          ))}
        </div>
        <button type="button" className={`${ghostBtnCls} mt-4`} onClick={addBank}>
          {s.bankAdd}
        </button>
      </Card>

      <Card>
        <h2 className="text-lg font-bold text-text-main">{s.overridesTitle}</h2>
        <p className="mt-1 text-sm text-text-muted">{s.overridesDesc}</p>
        {overrides.length === 0 ? (
          <p className="mt-3 text-sm text-text-subtle">{s.overridesNone}</p>
        ) : (
          <div className="mt-4 space-y-3">
            {overrides.map((o, i) => (
              <div
                key={`${o.bankId}-${o.months}-${i}`}
                className="flex flex-wrap items-end gap-x-4 gap-y-3 rounded-2xl border border-border/60 bg-card p-4"
              >
                <label className={labelCls}>
                  {s.overrideBank}
                  <select
                    value={o.bankId}
                    onChange={(e) =>
                      setOverrides((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, bankId: e.target.value } : x)),
                      )
                    }
                    className={inputCls}
                  >
                    {banks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={labelCls}>
                  {s.overrideMonths}
                  <select
                    value={o.months}
                    onChange={(e) =>
                      setOverrides((prev) =>
                        prev.map((x, j) =>
                          j === i
                            ? { ...x, months: Number(e.target.value) as EmiTenureMonths }
                            : x,
                        ),
                      )
                    }
                    className={inputCls}
                  >
                    {EMI_TENURE_MONTHS.filter((m) => tenures[m]?.offered).map((m) => (
                      <option key={m} value={m}>
                        {m} {s.monthsSuffix}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={labelCls}>
                  {s.rateLabel}
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={o.ratePct}
                    onChange={(e) =>
                      setOverrides((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, ratePct: e.target.value } : x)),
                      )
                    }
                    className={`${inputCls} w-28`}
                  />
                </label>
                <label className={labelCls}>
                  {s.bearerLabel}
                  <select
                    value={o.bearer}
                    onChange={(e) =>
                      setOverrides((prev) =>
                        prev.map((x, j) =>
                          j === i ? { ...x, bearer: e.target.value as EmiBearer } : x,
                        ),
                      )
                    }
                    className={inputCls}
                  >
                    {bearerOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className={ghostBtnCls}
                  onClick={() => setOverrides((prev) => prev.filter((_, j) => j !== i))}
                >
                  {s.overrideRemove}
                </button>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          className={`${ghostBtnCls} mt-4`}
          disabled={banks.length === 0 || draftConfig.tenures.length === 0}
          onClick={() =>
            setOverrides((prev) => [
              ...prev,
              {
                bankId: banks[0]?.id ?? "",
                months: draftConfig.tenures[0]?.months ?? 3,
                ratePct: "0",
                bearer: "bank",
              },
            ])
          }
        >
          {s.overrideAdd}
        </button>
      </Card>

      <Card>
        <h2 className="text-lg font-bold text-text-main">{s.previewTitle}</h2>
        <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3">
          <label className={labelCls}>
            {s.previewAmount}
            <input
              type="number"
              min="0"
              value={previewTaka}
              onChange={(e) => setPreviewTaka(e.target.value)}
              className={`${inputCls} w-40`}
            />
          </label>
          <label className={labelCls}>
            {s.previewBank}
            <select
              value={previewBank}
              onChange={(e) => setPreviewBank(e.target.value)}
              className={inputCls}
            >
              <option value="">{s.previewBankAny}</option>
              {banks
                .filter((b) => b.enabled)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
          {previewCheapest ? (
            <p className="pb-2 text-sm font-semibold text-text-main">
              {interpolate(s.previewFrom, {
                amount: formatPoisha(previewCheapest.monthlyPoisha),
              })}
            </p>
          ) : null}
        </div>
        {previewPlans.length === 0 ? (
          <p className="mt-3 text-sm text-text-subtle">{s.previewIneligible}</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs text-text-muted">
                  <th className="py-2 pr-4 font-semibold">{s.previewColMonths}</th>
                  <th className="py-2 pr-4 font-semibold">{s.previewColMonthly}</th>
                  <th className="py-2 pr-4 font-semibold">{s.previewColTotal}</th>
                  <th className="py-2 font-semibold">{s.previewColInterest}</th>
                </tr>
              </thead>
              <tbody>
                {previewPlans.map((plan) => (
                  <tr key={plan.months} className="border-b border-border/40">
                    <td className="py-2 pr-4 font-semibold text-text-main">
                      {plan.months} {s.monthsSuffix}
                    </td>
                    <td className="tnum py-2 pr-4 font-mono text-text-main">
                      {formatPoisha(plan.monthlyPoisha)}
                    </td>
                    <td className="tnum py-2 pr-4 font-mono text-text-main">
                      {formatPoisha(plan.totalPayablePoisha)}
                    </td>
                    <td className="py-2 text-text-muted">
                      {plan.interestPoisha === 0
                        ? s.previewZero
                        : plan.bearer === "merchant"
                          ? interpolate(s.previewMerchantCost, {
                              amount: formatPoisha(plan.merchantCostPoisha),
                            })
                          : plan.bearer === "customer"
                            ? interpolate(s.previewCustomerInterest, {
                                amount: formatPoisha(plan.customerInterestPoisha),
                              })
                            : interpolate(s.previewBankAbsorbs, {
                                amount: formatPoisha(plan.interestPoisha),
                              })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <label className={labelCls}>
          {shared.reasonLabel}
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={s.reasonPlaceholder}
            className={inputCls}
          />
        </label>
        {status ? <p className="mt-3 text-sm text-text-main">{status}</p> : null}
        {problems.length > 0 ? (
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-danger">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        <div className="mt-4 flex items-center gap-3">
          <button type="button" className={saveBtnCls} disabled={busy} onClick={() => void handleSave()}>
            {busy ? s.saving : s.saveBtn}
          </button>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-text-muted">{s.footer}</p>
      </Card>
    </div>
  );
}
