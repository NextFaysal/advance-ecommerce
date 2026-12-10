"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { formatDate } from "./labels";
import { BD_TOOLS_STRINGS } from "./strings";

interface ClaimItem {
  id: string;
  trackingId: string;
  orderNumber: string;
  courier: string;
  itemValue: number;
  daysStuck: number;
  status: "submitted" | "investigating" | "compensated" | "resolved_returned";
  compensatedAmount: number;
  notes: string;
  date: string;
}

const INITIAL_CLAIMS: ClaimItem[] = [
  {
    id: "cl_1",
    trackingId: "STD90112344",
    orderNumber: "#ORD-8712",
    courier: "Steadfast Courier",
    itemValue: 2400,
    daysStuck: 9,
    status: "investigating",
    compensatedAmount: 0,
    notes: "রংপুর হাবে ৯ দিন ধরে কোনো আপডেট নেই, রাইডার ফোন ধরছে না।",
    date: "28 Oct, 2026",
  },
  {
    id: "cl_2",
    trackingId: "PT44119900",
    orderNumber: "#ORD-8690",
    courier: "Pathao Courier",
    itemValue: 1850,
    daysStuck: 14,
    status: "compensated",
    compensatedAmount: 1850,
    notes: "পার্সেল ট্রানজিটে হারিয়ে গিয়েছিল, কুরিয়ার ক্ষতিপূরণ মঞ্জুর করেছে।",
    date: "24 Oct, 2026",
  },
];

export function CourierDisputeClaimPanel() {
  const { locale } = useLocale();
  const s = pick(locale, BD_TOOLS_STRINGS);
  const [claims, setClaims] = useState<ClaimItem[]>(INITIAL_CLAIMS);

  const [trackingId, setTrackingId] = useState("");
  const [orderNumber, setOrderNumber] = useState("");
  const [courier, setCourier] = useState("Steadfast Courier");
  const [itemValue, setItemValue] = useState(1500);
  const [daysStuck, setDaysStuck] = useState(7);
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const handleSubmitClaim = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackingId.trim()) return;

    const newClaim: ClaimItem = {
      id: `cl_${Date.now()}`,
      trackingId: trackingId.trim().toUpperCase(),
      orderNumber: orderNumber.trim() || `#ORD-${Math.floor(1000 + Math.random() * 9000)}`,
      courier,
      itemValue,
      daysStuck,
      status: "submitted",
      compensatedAmount: 0,
      notes: notes.trim() || s.dcDefaultNote,
      date: formatDate(new Date().toISOString(), locale),
    };

    setClaims([newClaim, ...claims]);
    setMsg(interpolate(s.dcSuccess, { tracking: newClaim.trackingId }));

    setTrackingId("");
    setOrderNumber("");
    setNotes("");
  };

  const handleStatusChange = (id: string, newStatus: ClaimItem["status"], compAmt?: number) => {
    setClaims(
      claims.map((c) =>
        c.id === id
          ? {
              ...c,
              status: newStatus,
              compensatedAmount: compAmt !== undefined ? compAmt : c.compensatedAmount,
            }
          : c
      )
    );
  };

  const totalCompensated = claims.reduce((sum, c) => sum + c.compensatedAmount, 0);
  const totalPendingClaim = claims
    .filter((c) => c.status === "submitted" || c.status === "investigating")
    .reduce((sum, c) => sum + c.itemValue, 0);
  const numFmt = locale === "bn" ? "bn-BD" : "en-BD";

  const statusLabel = (status: ClaimItem["status"]): string =>
    status === "compensated"
      ? s.dcStatusCompensated
      : status === "investigating"
        ? s.dcStatusInvestigating
        : status === "resolved_returned"
          ? s.dcStatusReturned
          : s.dcStatusSubmitted;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-base font-semibold text-text-main">{s.dcTitle}</h2>
        <p className="mt-0.5 text-xs text-text-muted">{s.dcIntro}</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4">
          <span className="text-xs text-text-muted">{s.dcStatTotal}</span>
          <p className="mt-1 text-2xl font-bold text-text-main">{interpolate(s.rtCountSuffix, { count: claims.length })}</p>
        </div>
        <div className="rounded-xl border border-border bg-emerald-50/50 p-4">
          <span className="text-xs text-emerald-800 font-medium">{s.dcStatCompensated}</span>
          <p className="mt-1 text-2xl font-bold text-emerald-800">৳ {totalCompensated.toLocaleString(numFmt)}</p>
        </div>
        <div className="rounded-xl border border-border bg-amber-50/50 p-4">
          <span className="text-xs text-amber-800 font-medium">{s.dcStatPending}</span>
          <p className="mt-1 text-2xl font-bold text-amber-800">৳ {totalPendingClaim.toLocaleString(numFmt)}</p>
        </div>
      </div>

      {/* New Claim Form */}
      <Card className="p-5 border border-brand-200 bg-brand-50/15">
        <form onSubmit={handleSubmitClaim} className="space-y-4">
          <h3 className="text-sm font-semibold text-text-main">{s.dcFormTitle}</h3>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcTrackingLabel}</label>
              <input
                type="text"
                required
                value={trackingId}
                onChange={(e) => setTrackingId(e.target.value)}
                placeholder="STD12345678"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs font-mono outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcOrderLabel}</label>
              <input
                type="text"
                value={orderNumber}
                onChange={(e) => setOrderNumber(e.target.value)}
                placeholder="#ORD-8940"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcCourierLabel}</label>
              <select
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none"
              >
                <option value="Steadfast Courier">Steadfast Courier</option>
                <option value="Pathao Courier">Pathao Courier</option>
                <option value="RedX Logistics">RedX Logistics</option>
                <option value="Paperfly">Paperfly</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcValueLabel}</label>
              <input
                type="number"
                value={itemValue}
                onChange={(e) => setItemValue(Number(e.target.value))}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcDaysLabel}</label>
              <input
                type="number"
                value={daysStuck}
                onChange={(e) => setDaysStuck(Number(e.target.value))}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.dcNotesLabel}</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={s.dcNotesPlaceholder}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-xs text-text-muted">{s.dcTip}</span>
            <Button type="submit">
              <Icon name="alert" size={15} className="mr-1.5 inline" />
              {s.dcSubmit}
            </Button>
          </div>

          {msg && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-800">
              ✓ {msg}
            </div>
          )}
        </form>
      </Card>

      {/* Claims List Table */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-surface-2 text-text-muted">
            <tr>
              <th className="p-3">{s.dcColTrackingDate}</th>
              <th className="p-3">{s.dcColCourierOrder}</th>
              <th className="p-3">{s.dcColValue}</th>
              <th className="p-3">{s.dcColStuck}</th>
              <th className="p-3">{s.dcColStatus}</th>
              <th className="p-3">{s.dcColCompensated}</th>
              <th className="p-3 text-right">{s.dcColUpdate}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {claims.map((c) => (
              <tr key={c.id} className="hover:bg-surface-1">
                <td className="p-3">
                  <span className="font-mono font-bold text-text-main">{c.trackingId}</span>
                  <span className="block text-[11px] text-text-muted">{c.date}</span>
                </td>
                <td className="p-3">
                  <span className="font-semibold text-text-main">{c.courier}</span>
                  <span className="block text-[11px] text-text-muted">{c.orderNumber}</span>
                </td>
                <td className="p-3 font-bold text-text-main">৳ {c.itemValue}</td>
                <td className="p-3">
                  <Badge tone={c.daysStuck >= 10 ? "danger" : "warning"}>
                    {interpolate(s.dcDaysSuffix, { days: c.daysStuck })}
                  </Badge>
                </td>
                <td className="p-3">
                  <Badge
                    tone={
                      c.status === "compensated"
                        ? "success"
                        : c.status === "investigating"
                        ? "warning"
                        : c.status === "resolved_returned"
                        ? "info"
                        : "neutral"
                    }
                  >
                    {statusLabel(c.status)}
                  </Badge>
                </td>
                <td className="p-3 font-mono font-bold text-emerald-600">
                  {c.compensatedAmount > 0 ? `৳ ${c.compensatedAmount}` : "—"}
                </td>
                <td className="p-3 text-right">
                  {c.status !== "compensated" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleStatusChange(c.id, "compensated", c.itemValue)}
                      className="text-[11px] text-emerald-700 hover:bg-emerald-50"
                    >
                      {s.dcGotCompensation}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
