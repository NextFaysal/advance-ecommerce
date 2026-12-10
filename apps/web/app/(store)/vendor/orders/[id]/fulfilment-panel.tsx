"use client";

/**
 * Vendor parcel fulfilment panel (Phase 5) — actions + status
 * timeline on the sub-order detail page. Server enforces both flags,
 * ACTIVE vendor, own sub-order and the state machine; this panel only
 * renders what the server says is available and surfaces coded bn/en
 * errors. Delivery is courier/staff authority — no button for it.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { formatBdt } from "@/checkout/pricing";
import { formatDisplayDate } from "@/lib/format-date";
import type { VendorFulfilmentView } from "@/vendors/fulfilment";
import {
  apiErrorMessage, errorClass, ghostBtn, inputClass, labelClass, okClass, primaryBtn,
} from "../../_strings";

const STATUS_LABELS: Record<string, { bn: string; en: string }> = {
  PENDING: { bn: "নতুন অর্ডার", en: "New" },
  CONFIRMED: { bn: "গৃহীত", en: "Accepted" },
  PROCESSING: { bn: "প্রসেস হচ্ছে", en: "Processing" },
  PACKED: { bn: "প্যাক করা", en: "Packed" },
  READY_TO_SHIP: { bn: "পাঠানোর জন্য প্রস্তুত", en: "Ready to ship" },
  SHIPPED: { bn: "পাঠানো হয়েছে", en: "Shipped" },
  DELIVERED: { bn: "ডেলিভার্ড", en: "Delivered" },
  FAILED: { bn: "ডেলিভারি ব্যর্থ", en: "Delivery failed" },
  RETURNING: { bn: "ফেরত আসছে", en: "Returning" },
  RETURNED: { bn: "ফেরত এসেছে", en: "Returned" },
  CANCEL_REQUESTED: { bn: "বাতিলের অনুরোধ পাঠানো", en: "Cancellation requested" },
  CANCELLED: { bn: "বাতিল", en: "Cancelled" },
  CREATED: { bn: "বুকিং তৈরি", en: "Booking created" },
  PICKED_UP: { bn: "কুরিয়ার নিয়েছে", en: "Picked up" },
  IN_TRANSIT: { bn: "পথে আছে", en: "In transit" },
  OUT_FOR_DELIVERY: { bn: "ডেলিভারির পথে", en: "Out for delivery" },
};

const T = {
  bn: {
    title: "পার্সেল প্রসেসিং",
    accept: "অর্ডার গ্রহণ করুন",
    pack: "প্যাক করা হয়েছে",
    ready: "পাঠানোর জন্য প্রস্তুত",
    shipCourier: "কুরিয়ারে বুকিং দিয়ে পাঠান",
    courier: "কুরিয়ার",
    live: "লাইভ",
    sandbox: "স্যান্ডবক্স (পরীক্ষামূলক — আসল কুরিয়ার নয়)",
    unavailable: "কনফিগার করা নেই",
    manualTitle: "নিজের কুরিয়ারে পাঠিয়েছেন? ট্র্যাকিং দিন",
    manualProvider: "কুরিয়ারের নাম",
    tracking: "ট্র্যাকিং আইডি",
    label: "লেবেল লিংক (ঐচ্ছিক, https://)",
    shipManual: "ট্র্যাকিংসহ পাঠানো হিসেবে চিহ্নিত করুন",
    cancelRequest: "বাতিলের অনুরোধ পাঠান",
    cancelReason: "বাতিলের কারণ (স্টাফ সিদ্ধান্ত নেবেন)",
    withdraw: "বাতিলের অনুরোধ ফিরিয়ে নিন",
    busy: "কাজ চলছে…",
    done: "হয়ে গেছে।",
    failed: "কাজটি করা যায়নি — আবার চেষ্টা করুন।",
    locked: "মার্কেটপ্লেস মডিউল বন্ধ থাকায় এখন অর্ডার প্রসেস করা যাচ্ছে না।",
    timeline: "স্ট্যাটাস টাইমলাইন",
    parcel: "পার্সেল",
    cod: "পার্সেল COD",
    charge: "কুরিয়ার চার্জ",
    labelLink: "লেবেল দেখুন",
    pickup: "পিকআপ ঠিকানা (বুকিং নোটে যাবে)",
    shippedNote: "ডেলিভারি সম্পন্ন হলে স্ট্যাটাস কুরিয়ার/স্টাফ আপডেট করবেন — তখনই কমিশন হিসাব হবে।",
    cancelPending: "বাতিলের অনুরোধ স্টাফের সিদ্ধান্তের অপেক্ষায় আছে।",
  },
  en: {
    title: "Parcel fulfilment",
    accept: "Accept order",
    pack: "Mark packed",
    ready: "Ready to ship",
    shipCourier: "Book courier & ship",
    courier: "Courier",
    live: "live",
    sandbox: "sandbox (test — no real courier)",
    unavailable: "not configured",
    manualTitle: "Shipped with your own courier? Enter tracking",
    manualProvider: "Courier name",
    tracking: "Tracking id",
    label: "Label link (optional, https://)",
    shipManual: "Mark shipped with tracking",
    cancelRequest: "Request cancellation",
    cancelReason: "Cancellation reason (staff decide)",
    withdraw: "Withdraw cancellation request",
    busy: "Working…",
    done: "Done.",
    failed: "Could not complete — please retry.",
    locked: "Marketplace module is off, so orders cannot be processed right now.",
    timeline: "Status timeline",
    parcel: "Parcel",
    cod: "Parcel COD",
    charge: "Courier charge",
    labelLink: "View label",
    pickup: "Pickup address (rides the booking note)",
    shippedNote: "Delivery status is updated by the courier/store — commission is calculated then.",
    cancelPending: "Cancellation request is waiting for the store's decision.",
  },
};

export default function VendorFulfilmentPanel({
  subOrderId,
  view,
  canWrite,
}: {
  subOrderId: string;
  view: VendorFulfilmentView;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const t = pick(locale, T);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const bookable = view.courierOptions.filter((o) => o.mode !== "unavailable");
  const [provider, setProvider] = useState<string>(bookable[0]?.provider ?? "");
  const [manualProvider, setManualProvider] = useState("");
  const [trackingId, setTrackingId] = useState("");
  const [labelUrl, setLabelUrl] = useState("");
  const [reason, setReason] = useState("");
  const actions = new Set(view.availableActions);
  const statusLabel = (s: string) => STATUS_LABELS[s]?.[locale] ?? s;
  const date = (iso: string) =>
    formatDisplayDate(iso, locale, { variant: "plain", timeZone: "Asia/Dhaka" });

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await fetch(`/api/v1/public/vendor/orders/${subOrderId}/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorMessage(json, locale, t.failed));
        return;
      }
      setDone(true);
      router.refresh();
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 border-t border-border pt-5">
      <h3 className="font-display text-base font-bold text-text-main">
        {t.title}
        <span className="ml-2 text-sm font-medium text-text-muted">{statusLabel(view.status)}</span>
      </h3>

      {view.shipments.map((s) => (
        <div key={s.id} className="mt-3 rounded-2xl border border-border p-4 text-sm">
          <p className="font-semibold text-text-main">
            {t.parcel}: {s.provider}
            {s.trackingId ? <span className="font-mono"> · {s.trackingId}</span> : null}
            <span className="ml-2 font-medium text-text-muted">{statusLabel(s.status)}</span>
          </p>
          <p className="mt-1 text-text-muted">
            {t.cod}: {formatBdt(s.codAmountPoisha)}
            {s.chargePoisha > 0 ? <> · {t.charge}: {formatBdt(s.chargePoisha)}</> : null}
            {" · "}{date(s.createdAt)}
          </p>
          {s.labelUrl ? (
            <a
              href={s.labelUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-brand-600 underline dark:text-brand-400"
            >
              {t.labelLink}
            </a>
          ) : null}
          {s.events.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-text-muted">
              {s.events.map((e, i) => (
                <li key={i}>
                  {date(e.occurredAt)} — {statusLabel(e.status)}
                  {e.location ? ` · ${e.location}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}

      {view.status === "SHIPPED" ? (
        <p className="mt-3 text-sm text-text-muted">{t.shippedNote}</p>
      ) : null}
      {view.status === "CANCEL_REQUESTED" ? (
        <p className="mt-3 text-sm text-text-muted">{t.cancelPending}</p>
      ) : null}

      {!canWrite && view.availableActions.length > 0 ? (
        <p className="mt-3 text-sm text-text-muted">{t.locked}</p>
      ) : null}

      {canWrite ? (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-2">
            {actions.has("accept") ? (
              <button type="button" disabled={busy} className={primaryBtn} onClick={() => act({ action: "accept" })}>
                {busy ? t.busy : t.accept}
              </button>
            ) : null}
            {actions.has("pack") ? (
              <button type="button" disabled={busy} className={primaryBtn} onClick={() => act({ action: "pack" })}>
                {busy ? t.busy : t.pack}
              </button>
            ) : null}
            {actions.has("ready") ? (
              <button type="button" disabled={busy} className={primaryBtn} onClick={() => act({ action: "ready" })}>
                {busy ? t.busy : t.ready}
              </button>
            ) : null}
            {actions.has("withdraw-cancel") ? (
              <button type="button" disabled={busy} className={ghostBtn} onClick={() => act({ action: "withdraw-cancel" })}>
                {busy ? t.busy : t.withdraw}
              </button>
            ) : null}
          </div>

          {actions.has("ship-courier") ? (
            <div className="space-y-3 rounded-2xl border border-border p-4">
              <div>
                <label className={labelClass} htmlFor="vendor-courier">{t.courier}</label>
                <select
                  id="vendor-courier"
                  className={inputClass}
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                >
                  {view.courierOptions.map((o) => (
                    <option key={o.provider} value={o.provider} disabled={o.mode === "unavailable"}>
                      {o.provider} — {o.mode === "live" ? t.live : o.mode === "sandbox" ? t.sandbox : t.unavailable}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-text-muted">
                {t.pickup}: {[view.pickup.name, view.pickup.phone, view.pickup.addressLine, view.pickup.district]
                  .filter(Boolean).join(", ")}
              </p>
              <button
                type="button"
                disabled={busy || !provider}
                className={primaryBtn}
                onClick={() => act({ action: "ship-courier", provider })}
              >
                {busy ? t.busy : t.shipCourier}
              </button>
            </div>
          ) : null}

          {actions.has("ship-manual") ? (
            <div className="space-y-3 rounded-2xl border border-border p-4">
              <p className="text-sm font-semibold text-text-main">{t.manualTitle}</p>
              <div>
                <label className={labelClass} htmlFor="vendor-manual-provider">{t.manualProvider}</label>
                <input id="vendor-manual-provider" className={inputClass} value={manualProvider}
                  onChange={(e) => setManualProvider(e.target.value)} maxLength={60} />
              </div>
              <div>
                <label className={labelClass} htmlFor="vendor-tracking">{t.tracking}</label>
                <input id="vendor-tracking" className={inputClass} value={trackingId}
                  onChange={(e) => setTrackingId(e.target.value)} maxLength={120} />
              </div>
              <div>
                <label className={labelClass} htmlFor="vendor-label">{t.label}</label>
                <input id="vendor-label" className={inputClass} value={labelUrl}
                  onChange={(e) => setLabelUrl(e.target.value)} maxLength={500} inputMode="url" />
              </div>
              <button
                type="button"
                disabled={busy || !manualProvider.trim() || !trackingId.trim()}
                className={ghostBtn}
                onClick={() =>
                  act({
                    action: "ship-manual",
                    manualProvider: manualProvider.trim(),
                    trackingId: trackingId.trim(),
                    labelUrl: labelUrl.trim() || null,
                  })
                }
              >
                {busy ? t.busy : t.shipManual}
              </button>
            </div>
          ) : null}

          {actions.has("cancel-request") ? (
            <div className="space-y-3 rounded-2xl border border-border p-4">
              <div>
                <label className={labelClass} htmlFor="vendor-cancel-reason">{t.cancelReason}</label>
                <textarea id="vendor-cancel-reason" className={inputClass} value={reason}
                  onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />
              </div>
              <button
                type="button"
                disabled={busy || !reason.trim()}
                className={ghostBtn}
                onClick={() => act({ action: "cancel-request", reason: reason.trim() })}
              >
                {busy ? t.busy : t.cancelRequest}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? <p className={`${errorClass} mt-3`} role="alert">{error}</p> : null}
      {done && !error ? <p className={`${okClass} mt-3`}>{t.done}</p> : null}

      {view.timeline.length > 0 ? (
        <div className="mt-5">
          <h4 className="text-sm font-semibold text-text-main">{t.timeline}</h4>
          <ol className="mt-2 space-y-1.5 text-sm text-text-muted">
            {view.timeline.map((entry, i) => (
              <li key={i}>
                {date(entry.at)}
                {entry.from && entry.to ? <> — {statusLabel(entry.from)} → {statusLabel(entry.to)}</> : null}
                {entry.reason ? <span className="block text-xs">{entry.reason}</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
