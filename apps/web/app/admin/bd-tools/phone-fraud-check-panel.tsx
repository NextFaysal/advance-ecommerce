"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Money } from "@/components/ui/money";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { BD_TOOLS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";
export interface CourierBreakdown {
  courier: string;
  courierName: string;
  source: "external_api" | "unavailable";
  available: boolean;
  status: string;
  reasonBn?: string;
  reasonEn?: string;
  delivered?: number;
  cancelled?: number;
  returned?: number;
  successRatePercent?: number | null;
}

export interface CourierPhoneHistory {
  phone: string;
  phoneMasked: string;
  phoneIsFull: boolean;
  isBlacklisted: boolean;
  blacklistReason?: string;
  isCustomerBlocked: boolean;
  isWhitelisted: boolean;
  whitelistReason?: string;
  totalParcels: number;
  totalDelivered: number;
  totalCancelled: number;
  totalReturned: number;
  successRatePercent: number | null;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN";
  suggestedAction: string;
  suggestedActionTextBn: string;
  suggestedActionTextEn: string;
  courierBreakdown: CourierBreakdown[];
  storeHistory: {
    source: "own_store";
    totalOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    returnedOrders: number;
    lifetimeValuePoisha: number;
    shipmentsByProvider: {
      provider: string;
      total: number;
      delivered: number;
      failedOrReturned: number;
    }[];
  };
}

export function PhoneFraudCheckPanel() {
  const { locale } = useLocale();
  const s = pick(locale, BD_TOOLS_STRINGS);
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CourierPhoneHistory | null>(null);

  const handleSearch = async (targetPhone?: string) => {
    const query = (targetPhone ?? phone).trim();
    if (!query) {
      setError(s.pfErrEmpty);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/v1/admin/bd/phone-fraud-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: query }),
      });

      const json = await res.json().catch(() => null);

      if (!res.ok) {
        setError(apiErrorText(json?.error, locale, s.pfErrFailed));
        setResult(null);
        return;
      }

      if (json?.data) {
        setResult(json.data as CourierPhoneHistory);
        setPhone(query);
      }
    } catch {
      setError(s.pfErrNetwork);
    } finally {
      setLoading(false);
    }
  };

  const riskBadgeTone =
    result?.riskLevel === "HIGH"
      ? "danger"
      : result?.riskLevel === "LOW"
        ? "success"
        : "warning";

  return (
    <div className="space-y-6">
      {/* Header & Search */}
      <div className="rounded-xl border border-brand-200 bg-brand-50/25 p-5">
        <h2 className="text-base font-semibold text-text-main">{s.pfTitle}</h2>
        <p className="mt-1 text-xs text-text-muted">{s.pfIntro}</p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSearch();
          }}
          className="mt-4 flex flex-wrap items-center gap-2"
        >
          <div className="relative flex-1 min-w-[240px]">
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="017XXXXXXXX"
              className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm font-mono outline-none focus:border-brand-500 focus:ring-[3px] focus:ring-brand-100"
            />
          </div>
          <Button type="submit" disabled={loading}>
            {loading ? (
              s.pfChecking
            ) : (
              <>
                <Icon name="search" size={16} className="mr-1.5 inline" />
                {s.pfCheck}
              </>
            )}
          </Button>
        </form>

        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
            ⚠ {error}
          </div>
        )}
      </div>

      {/* Result Display */}
      {result && (
        <div className="space-y-5 animate-in fade-in duration-300">
          {/* Top Score Banner */}
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-lg font-bold text-text-main">{result.phone}</span>
                  <Badge tone={riskBadgeTone}>
                    {result.riskLevel === "HIGH"
                      ? s.pfRiskHigh
                      : result.riskLevel === "MEDIUM"
                        ? s.pfRiskMedium
                        : result.riskLevel === "LOW"
                          ? s.pfRiskLow
                          : s.pfRiskUnknown}
                  </Badge>
                  {result.isBlacklisted && <Badge tone="danger">{s.pfBlacklisted}</Badge>}
                  {result.isCustomerBlocked && <Badge tone="danger">{s.pfCustomerBlocked}</Badge>}
                  {result.isWhitelisted && <Badge tone="success">{s.pfWhitelisted}</Badge>}
                </div>
                <p className="mt-1 text-sm font-medium text-text-main">
                  {locale === "bn" ? result.suggestedActionTextBn : result.suggestedActionTextEn}
                </p>
                {result.blacklistReason && (
                  <p className="mt-1 text-xs text-rose-600">{s.pfReasonPrefix} {result.blacklistReason}</p>
                )}
              </div>

              {/* External-API totals — real sources only; null rate
                  means no courier API returned data (never faked). */}
              <div className="flex items-center gap-4 rounded-xl bg-surface-2 px-4 py-3">
                {result.successRatePercent === null ? (
                  <div className="text-center">
                    <span className="block text-sm font-semibold text-text-muted">
                      {s.pfNoExternalData}
                    </span>
                    <span className="text-[11px] font-medium text-text-muted">{s.pfExternalTotals}</span>
                  </div>
                ) : (
                  <>
                    <div className="text-center">
                      <span className="block text-2xl font-black text-brand-600 dark:text-brand-300">
                        {result.successRatePercent}%
                      </span>
                      <span className="text-[11px] font-medium text-text-muted">{s.pfSuccessRate}</span>
                    </div>
                    <div className="h-8 w-px bg-border" />
                    <div className="text-xs space-y-0.5">
                      <p className="text-success-solid font-medium">{interpolate(s.pfReceived, { count: result.totalDelivered })}</p>
                      <p className="text-danger font-medium">{interpolate(s.pfCancelled, { count: result.totalCancelled })}</p>
                      <p className="text-text-muted">{interpolate(s.pfTotalBookings, { count: result.totalParcels })}</p>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Quick actions need the FULL number — hidden for masked
                viewers (the API never sent it to them). */}
            {result.phoneIsFull && (
            <div className="mt-4 flex flex-wrap gap-2 pt-3 border-t border-border">
              <a
                href={`https://wa.me/880${result.phone.slice(-10)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
              >
                <Icon name="phone" size={14} className="mr-1.5" />
                {s.pfWhatsappChat}
              </a>
              <a
                href={`tel:${result.phone}`}
                className="inline-flex items-center rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-text-main transition hover:bg-brand-soft"
              >
                <Icon name="phone" size={14} className="mr-1.5" />
                {s.pfCallNow}
              </a>
            </div>
            )}
          </Card>

          {/* Courier Breakdown Grid */}
          <div>
            <h3 className="mb-3 font-display text-sm font-semibold text-text-main">{s.pfBreakdownTitle}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {result.courierBreakdown.map((c) => (
                <div
                  key={c.courier}
                  className="rounded-xl border border-border bg-card p-3.5 shadow-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-text-main">{c.courierName}</span>
                    {c.available && c.successRatePercent != null ? (
                      <Badge tone={c.successRatePercent >= 80 ? "success" : c.successRatePercent >= 60 ? "warning" : "danger"}>
                        {c.successRatePercent}%
                      </Badge>
                    ) : (
                      <Badge tone="warning">{s.pfSourceUnavailable}</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] font-medium text-text-muted">
                    {c.available ? s.pfSourceExternal : s.pfSourceUnavailable}
                  </p>
                  {c.available ? (
                    <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded bg-emerald-50/60 p-2 text-emerald-800">
                        <span className="block text-[10px] text-text-muted">{s.pfDelivered}</span>
                        <span className="font-bold">{interpolate(s.pfCountSuffix, { count: c.delivered ?? 0 })}</span>
                      </div>
                      <div className="rounded bg-rose-50/60 p-2 text-rose-800">
                        <span className="block text-[10px] text-text-muted">{s.pfCancelledLabel}</span>
                        <span className="font-bold">{interpolate(s.pfCountSuffix, { count: c.cancelled ?? 0 })}</span>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-3 text-xs text-text-muted">
                      {locale === "bn" ? c.reasonBn : c.reasonEn}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Store History */}
          <div className="rounded-xl border border-border bg-surface-2 p-4">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted">{s.pfStoreTitle} · {s.pfSourceOwnStore}</h4>
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-4 text-sm">
              <div>
                <span className="block text-xs text-text-muted">{s.pfStoreTotal}</span>
                <span className="font-semibold text-text-main">{interpolate(s.pfCountSuffix, { count: result.storeHistory.totalOrders })}</span>
              </div>
              <div>
                <span className="block text-xs text-text-muted">{s.pfStoreDelivered}</span>
                <span className="font-semibold text-emerald-600">{interpolate(s.pfCountSuffix, { count: result.storeHistory.deliveredOrders })}</span>
              </div>
              <div>
                <span className="block text-xs text-text-muted">{s.pfStoreCancelled}</span>
                <span className="font-semibold text-rose-600">{interpolate(s.pfCountSuffix, { count: result.storeHistory.cancelledOrders })}</span>
              </div>
              <div>
                <span className="block text-xs text-text-muted">{s.pfStoreValue}</span>
                <span className="font-semibold text-text-main">
                  <Money poisha={result.storeHistory.lifetimeValuePoisha} />
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
