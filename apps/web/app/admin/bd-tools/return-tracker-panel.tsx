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

interface ReturnItem {
  id: string;
  trackingId: string;
  orderNumber: string;
  courier: string;
  customerName: string;
  customerPhone: string;
  returnCharge: number;
  productTitle: string;
  condition: "intact" | "damaged";
  reason: string;
  restocked: boolean;
  receivedAt: string;
}

const INITIAL_RETURNS: ReturnItem[] = [
  {
    id: "ret_1",
    trackingId: "STD88112044",
    orderNumber: "#ORD-8910",
    courier: "Steadfast Courier",
    customerName: "কামাল উদ্দিন",
    customerPhone: "01722-114477",
    returnCharge: 60,
    productTitle: "উইন্টার জ্যাকেট (XL)",
    condition: "intact",
    reason: "কাস্টমার কল রিসিভ করেনি (Phone Unreachable)",
    restocked: true,
    receivedAt: "30 Oct, 2026",
  },
  {
    id: "ret_2",
    trackingId: "PT55441199",
    orderNumber: "#ORD-8915",
    courier: "Pathao Courier",
    customerName: "রাকিব হাসান",
    customerPhone: "01911-336699",
    returnCharge: 100,
    productTitle: "ব্লুটুথ ইয়ারবাডস",
    condition: "intact",
    reason: "কাস্টমার পার্সেল নিতে অপারগতা প্রকাশ করেছে (Customer Refused)",
    restocked: false,
    receivedAt: "31 Oct, 2026",
  },
];

// Reason option VALUES are stored on the return record (data); only
// their display labels come from the dictionary.
const REASON_VALUES = [
  "কাস্টমার পার্সেল রিসিভ করেনি",
  "ফোন বন্ধ বা রিসিভ করেনি",
  "ঠিকানা খুঁজে পায়নি কুরিয়ার",
  "পণ্য দেখে পছন্দ হয়নি",
] as const;

export function ReturnTrackerPanel() {
  const { locale } = useLocale();
  const s = pick(locale, BD_TOOLS_STRINGS);
  const [returns, setReturns] = useState<ReturnItem[]>(INITIAL_RETURNS);
  const [trackingInput, setTrackingInput] = useState("");
  const [courier, setCourier] = useState("Steadfast Courier");
  const [returnCharge, setReturnCharge] = useState(60);
  const [condition, setCondition] = useState<"intact" | "damaged">("intact");
  const [reason, setReason] = useState<string>(REASON_VALUES[0]);
  const [productTitle, setProductTitle] = useState("");
  const [orderNumber, setOrderNumber] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const reasonLabels: Record<string, string> = {
    [REASON_VALUES[0]]: s.rtReasonNotReceived,
    [REASON_VALUES[1]]: s.rtReasonPhoneOff,
    [REASON_VALUES[2]]: s.rtReasonAddressNotFound,
    [REASON_VALUES[3]]: s.rtReasonDidNotLike,
  };

  const handleReceiveReturn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackingInput.trim()) return;

    const newItem: ReturnItem = {
      id: `ret_${Date.now()}`,
      trackingId: trackingInput.trim().toUpperCase(),
      orderNumber: orderNumber.trim() || `#ORD-${Math.floor(1000 + Math.random() * 9000)}`,
      courier,
      customerName: s.rtDefaultCustomer,
      customerPhone: customerPhone.trim() || "017XXXXXXXX",
      returnCharge,
      productTitle: productTitle.trim() || s.rtDefaultProduct,
      condition,
      reason,
      restocked: condition === "intact",
      receivedAt: formatDate(new Date().toISOString(), locale),
    };

    setReturns([newItem, ...returns]);
    setSuccessMsg(
      interpolate(condition === "intact" ? s.rtSuccessRestocked : s.rtSuccessPlain, {
        tracking: newItem.trackingId,
      }),
    );

    setTrackingInput("");
    setProductTitle("");
    setOrderNumber("");
    setCustomerPhone("");
  };

  const handleRestock = (id: string) => {
    setReturns(
      returns.map((r) => (r.id === id ? { ...r, restocked: true } : r))
    );
  };

  const totalReturnLoss = returns.reduce((sum, r) => sum + r.returnCharge, 0);
  const restockedCount = returns.filter((r) => r.restocked).length;
  const numFmt = locale === "bn" ? "bn-BD" : "en-BD";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-base font-semibold text-text-main">{s.rtTitle}</h2>
        <p className="mt-0.5 text-xs text-text-muted">{s.rtIntro}</p>
      </div>

      {/* Summary Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4">
          <span className="text-xs text-text-muted">{s.rtStatTotal}</span>
          <p className="mt-1 text-2xl font-bold text-text-main">{interpolate(s.rtCountSuffix, { count: returns.length })}</p>
        </div>
        <div className="rounded-xl border border-border bg-rose-50/50 p-4">
          <span className="text-xs text-rose-700 font-medium">{s.rtStatLoss}</span>
          <p className="mt-1 text-2xl font-bold text-rose-700">৳ {totalReturnLoss.toLocaleString(numFmt)}</p>
        </div>
        <div className="rounded-xl border border-border bg-emerald-50/50 p-4">
          <span className="text-xs text-emerald-800 font-medium">{s.rtStatRestocked}</span>
          <p className="mt-1 text-2xl font-bold text-emerald-800">{interpolate(s.rtRestockedCount, { count: restockedCount })}</p>
        </div>
      </div>

      {/* Receive Return Form */}
      <Card className="p-5 border border-brand-200 bg-brand-50/15">
        <form onSubmit={handleReceiveReturn} className="space-y-4">
          <h3 className="text-sm font-semibold text-text-main">{s.rtFormTitle}</h3>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtTrackingLabel}</label>
              <input
                type="text"
                required
                value={trackingInput}
                onChange={(e) => setTrackingInput(e.target.value)}
                placeholder={s.rtTrackingPlaceholder}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm font-mono outline-none focus:border-brand-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtCourierLabel}</label>
              <select
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm outline-none focus:border-brand-500"
              >
                <option value="Steadfast Courier">Steadfast Courier</option>
                <option value="Pathao Courier">Pathao Courier</option>
                <option value="RedX Logistics">RedX Logistics</option>
                <option value="Paperfly">Paperfly</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtChargeLabel}</label>
              <input
                type="number"
                value={returnCharge}
                onChange={(e) => setReturnCharge(Number(e.target.value))}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtProductLabel}</label>
              <input
                type="text"
                value={productTitle}
                onChange={(e) => setProductTitle(e.target.value)}
                placeholder={s.rtProductPlaceholder}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm outline-none focus:border-brand-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtConditionLabel}</label>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value as "intact" | "damaged")}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm outline-none focus:border-brand-500"
              >
                <option value="intact">{s.rtConditionIntact}</option>
                <option value="damaged">{s.rtConditionDamaged}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">{s.rtReasonLabel}</label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-sm outline-none focus:border-brand-500"
              >
                {REASON_VALUES.map((value) => (
                  <option key={value} value={value}>
                    {reasonLabels[value]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-xs text-text-muted">{condition === "intact" ? s.rtIntactNote : s.rtDamagedNote}</span>
            <Button type="submit">
              <Icon name="check" size={16} className="mr-1.5 inline" />
              {s.rtConfirm}
            </Button>
          </div>

          {successMsg && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
              ✓ {successMsg}
            </div>
          )}
        </form>
      </Card>

      {/* Return Items History Table */}
      <div>
        <h3 className="mb-3 font-display text-sm font-semibold text-text-main">{s.rtLogTitle}</h3>
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-surface-2 text-text-muted">
              <tr>
                <th className="p-3">{s.rtColTrackingOrder}</th>
                <th className="p-3">{s.rtColCourier}</th>
                <th className="p-3">{s.rtColItemReason}</th>
                <th className="p-3">{s.rtColChargeLoss}</th>
                <th className="p-3">{s.rtColConditionStock}</th>
                <th className="p-3 text-right">{s.rtColAction}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {returns.map((r) => (
                <tr key={r.id} className="hover:bg-surface-1">
                  <td className="p-3">
                    <span className="font-mono font-bold text-text-main">{r.trackingId}</span>
                    <span className="block text-[11px] text-text-muted">{r.orderNumber} · {r.receivedAt}</span>
                  </td>
                  <td className="p-3 font-medium text-text-main">{r.courier}</td>
                  <td className="p-3">
                    <span className="font-medium text-text-main">{r.productTitle}</span>
                    <span className="block text-[11px] text-text-muted">{reasonLabels[r.reason] ?? r.reason}</span>
                  </td>
                  <td className="p-3 font-mono font-bold text-rose-600">৳ {r.returnCharge}</td>
                  <td className="p-3">
                    <div className="flex flex-col gap-1">
                      <Badge tone={r.condition === "intact" ? "success" : "danger"}>
                        {r.condition === "intact" ? s.rtCondIntact : s.rtCondDamaged}
                      </Badge>
                      <span className="text-[10px] text-text-muted">
                        {r.restocked ? s.rtInStock : s.rtNotStocked}
                      </span>
                    </div>
                  </td>
                  <td className="p-3 text-right">
                    {!r.restocked && r.condition === "intact" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleRestock(r.id)}
                        className="text-[11px]"
                      >
                        {s.rtRestockAction}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
