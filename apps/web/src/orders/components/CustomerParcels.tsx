/**
 * Customer per-seller parcels (Phase 5) — shared by the account
 * order card and the public track result. Pure presentation over
 * the customer projection of src/orders/suborder-lifecycle.ts
 * (commission economics are stripped server-side and never reach
 * this component). Renders nothing for a single house parcel — an
 * ordinary order's surface is unchanged.
 */
import { formatPoisha } from "@/components/ui/money";
import { pick, type Locale } from "@/i18n/locale";
import {
  subOrderDisplayLabel,
  subOrderStatusLabel,
  type SubOrderDerivation,
} from "../suborder-derivation";
import type { SubOrderParcelView } from "../suborder-lifecycle";

export type CustomerParcel = Omit<SubOrderParcelView, "commission">;

const STRINGS: Record<Locale, Record<string, string>> = {
  bn: {
    title: "আপনার পার্সেলসমূহ",
    house: "নিজস্ব স্টক",
    seller: "বিক্রেতা",
    total: "পার্সেল মোট",
    codDue: "ডেলিভারিতে দিতে হবে",
    codCollected: "সংগৃহীত",
    tracking: "ট্র্যাকিং",
    refundPending: "রিফান্ড অপেক্ষমাণ",
    refundSent: "রিফান্ড পাঠানো হয়েছে",
    returnedQty: "ফেরত",
  },
  en: {
    title: "Your parcels",
    house: "Own stock",
    seller: "Seller",
    total: "Parcel total",
    codDue: "Pay on delivery",
    codCollected: "Collected",
    tracking: "Tracking",
    refundPending: "Refund pending",
    refundSent: "Refund sent",
    returnedQty: "returned",
  },
};

const STATUS_CLS: Record<string, string> = {
  PENDING: "bg-surface-2 text-text-muted",
  PACKED: "bg-info-soft text-info-solid",
  SHIPPED: "bg-info-soft text-info-solid",
  DELIVERED: "bg-success-soft text-success-solid",
  CANCELLED: "bg-danger-soft text-danger",
  RETURNED: "bg-warning-soft text-warning-solid",
  CONFIRMED: "bg-surface-2 text-text-muted",
  PROCESSING: "bg-info-soft text-info-solid",
  READY_TO_SHIP: "bg-info-soft text-info-solid",
  CANCEL_REQUESTED: "bg-warning-soft text-warning-solid",
  FAILED: "bg-danger-soft text-danger",
  RETURNING: "bg-warning-soft text-warning-solid",
};

export function CustomerParcels({
  parcels,
  derivation,
  locale,
}: {
  parcels: CustomerParcel[];
  derivation: SubOrderDerivation | null;
  locale: Locale;
}) {
  const worthShowing =
    parcels.length > 1 || parcels.some((p) => p.vendorId !== null);
  if (!worthShowing) return null;
  const s = pick(locale, STRINGS);
  const displayLabel = subOrderDisplayLabel(derivation, locale);
  return (
    <div className="mt-3 rounded-xl border border-border/70 bg-surface-2/50 p-3 dark:bg-surface-2/30">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-text-main">{s.title}</h4>
        {displayLabel ? (
          <span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning-solid">
            {displayLabel}
          </span>
        ) : null}
      </div>
      <ul className="mt-2.5 space-y-2.5">
        {parcels.map((parcel) => (
          <li
            key={parcel.id}
            className="rounded-lg border border-border/60 bg-card px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <span className="text-sm font-semibold text-text-main">
                {parcel.vendorName ?? s.house}
              </span>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  STATUS_CLS[parcel.status] ?? "bg-surface-2 text-text-muted"
                }`}
              >
                {subOrderStatusLabel(parcel.status, locale)}
              </span>
              <span className="ml-auto font-mono text-xs text-text-muted">
                {parcel.subOrderNo}
              </span>
            </div>
            <p className="mt-1.5 text-sm leading-6 text-text-muted">
              {parcel.items
                .map(
                  (item) =>
                    `${item.productName} × ${item.quantity}` +
                    (item.returnedQuantity > 0
                      ? ` (${s.returnedQty} × ${item.returnedQuantity})`
                      : ""),
                )
                .join(", ")}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <span>
                <span className="text-text-muted">{s.total}: </span>
                <span className="tnum font-semibold text-text-main">
                  {formatPoisha(parcel.totalPoisha)}
                </span>
              </span>
              {parcel.codDuePoisha > 0 ? (
                <span>
                  <span className="text-text-muted">{s.codDue}: </span>
                  <span className="tnum font-semibold text-warning-solid">
                    {formatPoisha(parcel.codDuePoisha)}
                  </span>
                </span>
              ) : parcel.codCollectedPoisha > 0 ? (
                <span>
                  <span className="text-text-muted">{s.codCollected}: </span>
                  <span className="tnum font-medium text-text-main">
                    {formatPoisha(parcel.codCollectedPoisha)}
                  </span>
                </span>
              ) : null}
              {parcel.courier || parcel.trackingId ? (
                <span className="text-text-muted">
                  {parcel.courier ?? ""}
                  {parcel.trackingId ? (
                    <>
                      {parcel.courier ? " · " : ""}
                      {s.tracking}:{" "}
                      <span className="font-mono text-text-main">{parcel.trackingId}</span>
                    </>
                  ) : null}
                </span>
              ) : null}
            </div>
            {parcel.refund.pendingPoisha > 0 || parcel.refund.sentPoisha > 0 ? (
              <p className="mt-1.5 text-sm font-medium text-text-main">
                {parcel.refund.pendingPoisha > 0
                  ? `${s.refundPending}: ${formatPoisha(parcel.refund.pendingPoisha)}`
                  : `${s.refundSent}: ${formatPoisha(parcel.refund.sentPoisha)}`}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
