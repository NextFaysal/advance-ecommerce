"use client";

/**
 * Sub-orders (per-seller parcels) panel — order detail, Phase 5.
 *
 * Self-fetching by orderId from GET /api/v1/admin/orders/[id]/
 * suborders; renders NOTHING when the order has no slices (flags
 * OFF / ordinary orders — zero change). Each parcel card shows the
 * seller (or house), items, money split, COD collected/due,
 * commission state, shipment/tracking and per-parcel refund
 * clarity. Staff intervention (force status / reassign to house /
 * cancel slice) posts to the same endpoint with a mandatory reason;
 * the server audits, records any slice refund as PENDING in the
 * refund workbench, claws back commission and reconciles the
 * parent status. A 403 (no orders.view) degrades to a quiet note.
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatPoisha } from "@/components/ui/money";
import { pick, type Locale } from "../../../../src/i18n/locale";
import { useLocale } from "../../../../src/i18n/LocaleProvider";
import {
  subOrderDisplayLabel,
  subOrderStatusLabel,
  type SubOrderDerivation,
} from "../../../../src/orders/suborder-derivation";
import type { SubOrderParcelView } from "../../../../src/orders/suborder-lifecycle";
import { formatOrderDateTime } from "../list-helpers";
import { apiErrorText } from "@/admin/api-error";

const STRINGS: Record<Locale, Record<string, string>> = {
  bn: {
    title: "বিক্রেতা অনুযায়ী পার্সেল",
    subtitle: "প্রতিটি পার্সেল আলাদাভাবে প্যাক/শিপ/ডেলিভারি হয় — অর্ডারের অবস্থা পার্সেলগুলো থেকে মিলানো হয়।",
    house: "নিজস্ব স্টক (হাউস)",
    forbidden: "পার্সেল দেখার অনুমতি নেই।",
    loadFail: "পার্সেল লোড করা যায়নি।",
    items: "পণ্য",
    returnedQty: "ফেরত",
    subtotal: "সাবটোটাল",
    discount: "ছাড়",
    shipping: "ডেলিভারি চার্জ",
    codFee: "COD ফি",
    tax: "ট্যাক্স",
    total: "পার্সেল মোট",
    codCollected: "COD সংগৃহীত",
    codDue: "COD বাকি",
    commission: "কমিশন",
    commissionNone: "এখনো তৈরি হয়নি (ডেলিভারি/সংগ্রহের পর)",
    earning: "বিক্রেতার প্রাপ্য",
    adjustment: "সমন্বয়",
    payableAt: "প্রদেয় হবে",
    shipment: "শিপমেন্ট",
    noShipment: "এখনো বুকিং হয়নি",
    tracking: "ট্র্যাকিং",
    refund: "রিফান্ড",
    refundPending: "অপেক্ষমাণ",
    refundSent: "পাঠানো হয়েছে",
    refundNone: "রেকর্ড নেই",
    intervene: "হস্তক্ষেপ",
    reasonPlaceholder: "কারণ লিখুন (আবশ্যক) — অডিটে থাকবে",
    forceStatus: "অবস্থা বদলান",
    apply: "প্রয়োগ করুন",
    reassign: "নিজস্ব স্টকে সরান",
    cancelSlice: "পার্সেল বাতিল করুন",
    cancelHint: "বাতিলে এই পার্সেলের স্টক ফিরবে; টাকা নেওয়া থাকলে PENDING রিফান্ড রেকর্ড হবে।",
    done: "সম্পন্ন হয়েছে।",
    refundRecorded: "রিফান্ড রেকর্ড (PENDING)",
    parentStatus: "অর্ডারের অবস্থা এখন",
  },
  en: {
    title: "Parcels by seller",
    subtitle: "Each parcel packs/ships/delivers independently — the order status is derived from the parcels.",
    house: "Own stock (house)",
    forbidden: "No permission to view parcels.",
    loadFail: "Could not load parcels.",
    items: "Items",
    returnedQty: "returned",
    subtotal: "Subtotal",
    discount: "Discount",
    shipping: "Shipping",
    codFee: "COD fee",
    tax: "Tax",
    total: "Parcel total",
    codCollected: "COD collected",
    codDue: "COD due",
    commission: "Commission",
    commissionNone: "Not created yet (after delivery/collection)",
    earning: "Vendor earning",
    adjustment: "Adjustment",
    payableAt: "Payable from",
    shipment: "Shipment",
    noShipment: "Not booked yet",
    tracking: "Tracking",
    refund: "Refund",
    refundPending: "pending",
    refundSent: "sent",
    refundNone: "none recorded",
    intervene: "Intervene",
    reasonPlaceholder: "Reason (required) — kept in the audit log",
    forceStatus: "Force status",
    apply: "Apply",
    reassign: "Reassign to house",
    cancelSlice: "Cancel parcel",
    cancelHint: "Cancelling restores this parcel's stock; money taken becomes a PENDING refund.",
    done: "Done.",
    refundRecorded: "Refund recorded (PENDING)",
    parentStatus: "Order status now",
  },
};

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = {
  PENDING: "neutral",
  PACKED: "info",
  SHIPPED: "info",
  DELIVERED: "success",
  CANCELLED: "danger",
  RETURNED: "warning",
  CONFIRMED: "neutral",
  PROCESSING: "info",
  READY_TO_SHIP: "info",
  CANCEL_REQUESTED: "warning",
  FAILED: "danger",
  RETURNING: "warning",
};

const COMMISSION_LABEL: Record<Locale, Record<string, string>> = {
  bn: {
    PENDING: "অপেক্ষমাণ",
    PAYABLE: "প্রদেয়",
    PAID: "পরিশোধিত",
    VOIDED: "বাতিল",
  },
  en: {
    PENDING: "Pending",
    PAYABLE: "Payable",
    PAID: "Paid",
    VOIDED: "Voided",
  },
};

const FORCEABLE = ["PENDING", "PACKED", "SHIPPED", "DELIVERED", "RETURNED"] as const;

const inputCls =
  "min-h-[44px] w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100 dark:focus:ring-brand-900";

function MoneyRow({ label, poisha, strong }: { label: string; poisha: number; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-text-muted">{label}</dt>
      <dd className={`tnum ${strong ? "font-bold" : "font-medium"}`}>{formatPoisha(poisha)}</dd>
    </div>
  );
}

export function SubOrdersPanel({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const s = pick(locale, STRINGS);
  const [parcels, setParcels] = useState<SubOrderParcelView[] | null>(null);
  const [derivation, setDerivation] = useState<SubOrderDerivation | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/suborders`);
      if (res.status === 403) {
        setForbidden(true);
        setParcels([]);
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorText(json?.error, locale, `HTTP ${res.status}`));
      setParcels(json.data?.parcels ?? []);
      setDerivation(json.data?.derivation ?? null);
      setLoadError(null);
    } catch (e) {
      setLoadError(apiErrorText(e instanceof Error ? e : undefined, locale, s.loadFail));
      setParcels([]);
    }
    // s.loadFail is locale-derived; locale in deps covers it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  async function intervene(
    parcel: SubOrderParcelView,
    action: "force_status" | "reassign_house" | "cancel_slice",
  ) {
    const reason = (reasons[parcel.id] ?? "").trim();
    if (!reason) {
      setActionError(s.reasonPlaceholder);
      return;
    }
    setBusyId(parcel.id);
    setActionError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/suborders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subOrderId: parcel.id,
          action,
          ...(action === "force_status"
            ? { toStatus: targets[parcel.id] ?? "PACKED" }
            : {}),
          reason,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorText(json?.error, locale, `HTTP ${res.status}`));
      const intervention = json.data?.intervention;
      setParcels(json.data?.parcels ?? parcels);
      setDerivation(json.data?.derivation ?? derivation);
      setReasons((prev) => ({ ...prev, [parcel.id]: "" }));
      setNotice(
        `${s.done} ${parcel.subOrderNo}: ${intervention?.fromStatus ?? ""} → ${intervention?.toStatus ?? ""}` +
          (intervention?.refundAmountPoisha > 0
            ? ` · ${s.refundRecorded}: ${formatPoisha(intervention.refundAmountPoisha)}`
            : "") +
          (intervention?.parentStatus
            ? ` · ${s.parentStatus}: ${intervention.parentStatus}`
            : "") +
          (intervention?.refundError ? ` · ${intervention.refundError}` : ""),
      );
    } catch (e) {
      setActionError(apiErrorText(e instanceof Error ? e : undefined, locale, s.loadFail));
    } finally {
      setBusyId(null);
    }
  }

  // No slices = ordinary order: render nothing at all.
  if (parcels !== null && parcels.length === 0 && !forbidden && !loadError) return null;

  const displayLabel = subOrderDisplayLabel(derivation, locale);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{s.title}</h3>
          <p className="mt-0.5 text-small text-text-muted">{s.subtitle}</p>
        </div>
        {displayLabel ? <Badge tone="warning">{displayLabel}</Badge> : null}
      </div>

      {forbidden ? <p className="mt-3 text-small text-text-muted">{s.forbidden}</p> : null}
      {loadError ? (
        <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
          {loadError}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 rounded-xl bg-success-soft px-3 py-2 text-small text-success-solid">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
          {actionError}
        </p>
      ) : null}

      {parcels === null ? (
        <div role="status" aria-label={s.title} className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="skeleton-shimmer h-40 rounded-xl" />
          <div className="skeleton-shimmer h-40 rounded-xl" />
        </div>
      ) : (
        <div className="mt-4 grid items-start gap-4 xl:grid-cols-2">
          {parcels.map((parcel) => {
            const busy = busyId === parcel.id;
            const canCancel = ["PENDING", "CONFIRMED", "PROCESSING", "PACKED", "READY_TO_SHIP", "CANCEL_REQUESTED"].includes(parcel.status);
            const canReassign = parcel.vendorId !== null && canCancel;
            return (
              <section
                key={parcel.id}
                aria-label={parcel.subOrderNo}
                className="rounded-2xl border border-border/70 bg-card p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="min-w-0 truncate font-semibold">
                    {parcel.vendorName ?? s.house}
                  </h4>
                  <Badge tone={STATUS_TONE[parcel.status] ?? "neutral"}>
                    {subOrderStatusLabel(parcel.status, locale)}
                  </Badge>
                  <span className="ml-auto font-mono text-caption text-text-muted">
                    {parcel.subOrderNo}
                  </span>
                </div>

                <ul className="mt-3 space-y-1.5 text-small">
                  {parcel.items.map((item) => (
                    <li key={item.orderItemId} className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0">
                        <span className="font-medium">{item.productName}</span>{" "}
                        <span className="text-text-muted">
                          {item.sku} × {item.quantity}
                          {item.returnedQuantity > 0
                            ? ` · ${s.returnedQty} × ${item.returnedQuantity}`
                            : ""}
                        </span>
                      </span>
                      <span className="tnum shrink-0">{formatPoisha(item.lineTotalPoisha)}</span>
                    </li>
                  ))}
                </ul>

                <dl className="mt-3 space-y-1.5 border-t border-border pt-3 text-small">
                  <MoneyRow label={s.subtotal} poisha={parcel.subtotalPoisha} />
                  {parcel.discountPoisha > 0 ? (
                    <MoneyRow label={s.discount} poisha={-parcel.discountPoisha} />
                  ) : null}
                  <MoneyRow label={s.shipping} poisha={parcel.shippingPoisha} />
                  {parcel.codFeePoisha > 0 ? (
                    <MoneyRow label={s.codFee} poisha={parcel.codFeePoisha} />
                  ) : null}
                  {parcel.taxPoisha > 0 ? (
                    <MoneyRow label={s.tax} poisha={parcel.taxPoisha} />
                  ) : null}
                  <MoneyRow label={s.total} poisha={parcel.totalPoisha} strong />
                  <MoneyRow label={s.codCollected} poisha={parcel.codCollectedPoisha} />
                  {parcel.codDuePoisha > 0 ? (
                    <MoneyRow label={s.codDue} poisha={parcel.codDuePoisha} />
                  ) : null}
                </dl>

                <div className="mt-3 space-y-1.5 border-t border-border pt-3 text-small">
                  <p>
                    <span className="text-text-muted">{s.shipment}: </span>
                    {parcel.shipment || parcel.courier ? (
                      <span className="font-medium">
                        {parcel.courier ?? parcel.shipment?.provider}
                        {parcel.shipment ? ` · ${parcel.shipment.status}` : ""}
                        {parcel.trackingId ? (
                          <>
                            {" · "}
                            {s.tracking}: <span className="font-mono">{parcel.trackingId}</span>
                          </>
                        ) : null}
                      </span>
                    ) : (
                      <span className="text-text-muted">{s.noShipment}</span>
                    )}
                  </p>
                  <p>
                    <span className="text-text-muted">{s.commission}: </span>
                    {parcel.commission ? (
                      <span className="font-medium">
                        {pick(locale, COMMISSION_LABEL)[parcel.commission.status] ??
                          parcel.commission.status}{" "}
                        · {s.earning}: {formatPoisha(parcel.commission.netEarningPoisha)}
                        {parcel.commission.adjustmentPoisha !== 0
                          ? ` (${s.adjustment} ${formatPoisha(parcel.commission.adjustmentPoisha)})`
                          : ""}
                        {parcel.commission.payableAt
                          ? ` · ${s.payableAt}: ${formatOrderDateTime(parcel.commission.payableAt, locale)}`
                          : ""}
                      </span>
                    ) : (
                      <span className="text-text-muted">{s.commissionNone}</span>
                    )}
                  </p>
                  <p>
                    <span className="text-text-muted">{s.refund}: </span>
                    {parcel.refund.recordedPoisha > 0 ? (
                      <span className="font-medium">
                        {formatPoisha(parcel.refund.recordedPoisha)}
                        {parcel.refund.pendingPoisha > 0
                          ? ` · ${s.refundPending}: ${formatPoisha(parcel.refund.pendingPoisha)}`
                          : ""}
                        {parcel.refund.sentPoisha > 0
                          ? ` · ${s.refundSent}: ${formatPoisha(parcel.refund.sentPoisha)}`
                          : ""}
                      </span>
                    ) : (
                      <span className="text-text-muted">{s.refundNone}</span>
                    )}
                  </p>
                </div>

                <div className="mt-4 border-t border-border pt-3">
                  <label
                    className="mb-1.5 block text-small font-medium"
                    htmlFor={`suborder-reason-${parcel.id}`}
                  >
                    {s.intervene} — {parcel.subOrderNo}
                  </label>
                  <input
                    id={`suborder-reason-${parcel.id}`}
                    value={reasons[parcel.id] ?? ""}
                    onChange={(e) =>
                      setReasons((prev) => ({ ...prev, [parcel.id]: e.target.value }))
                    }
                    placeholder={s.reasonPlaceholder}
                    className={inputCls}
                  />
                  <div className="mt-2.5 flex flex-wrap items-stretch gap-2">
                    <select
                      aria-label={s.forceStatus}
                      value={targets[parcel.id] ?? "PACKED"}
                      onChange={(e) =>
                        setTargets((prev) => ({ ...prev, [parcel.id]: e.target.value }))
                      }
                      className="min-h-[44px] rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 dark:focus:ring-brand-900"
                    >
                      {FORCEABLE.map((status) => (
                        <option key={status} value={status}>
                          {subOrderStatusLabel(status, locale)}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      disabled={busy}
                      onClick={() => void intervene(parcel, "force_status")}
                    >
                      {s.forceStatus} · {s.apply}
                    </Button>
                    {canReassign ? (
                      <Button
                        variant="outline"
                        className="min-h-[44px]"
                        disabled={busy}
                        onClick={() => void intervene(parcel, "reassign_house")}
                      >
                        {s.reassign}
                      </Button>
                    ) : null}
                    {canCancel ? (
                      <Button
                        variant="outline"
                        className="min-h-[44px] text-danger"
                        disabled={busy}
                        onClick={() => void intervene(parcel, "cancel_slice")}
                      >
                        {s.cancelSlice}
                      </Button>
                    ) : null}
                  </div>
                  {canCancel ? (
                    <p className="mt-2 text-caption leading-relaxed text-text-muted">
                      {s.cancelHint}
                    </p>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/**
 * Header chip (Phase 5): the partially-delivered / partially-
 * returned / partially-cancelled headline next to the order status
 * badge, so mixed-parcel state is visible without opening the
 * shipments tab. Self-fetching; renders nothing for ordinary or
 * single-parcel orders.
 */
export function SubOrderDisplayChip({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/suborders`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        setLabel(subOrderDisplayLabel(json.data?.derivation ?? null, locale));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orderId, locale]);
  if (!label) return null;
  return <Badge tone="warning">{label}</Badge>;
}
