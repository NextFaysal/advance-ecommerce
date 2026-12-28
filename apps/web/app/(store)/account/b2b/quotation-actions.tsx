"use client";
/**
 * Buyer actions on a SENT or ACCEPTED quotation (ADV-14 + W5).
 *
 * SENT: accept (with the delivery-address form, prefilled from the
 * account) → the portal API flips SENT → ACCEPTED and runs the
 * wave-27 conversion service; the estimated grand total incl.
 * shipping is shown as the accept confirmation. Decline → REJECTED.
 *
 * ACCEPTED (a previous accept whose conversion was refused — credit
 * limit, overdue, missing address): retry-convert with the same
 * address form, or withdraw back to REJECTED. The buyer is never
 * stranded (audit High #5). Refusals come back bn+en with
 * taka-formatted amounts from src/b2b/portal.ts and are shown
 * verbatim; the page refreshes so the ACCEPTED state + retry form
 * appear after a failed first accept.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatBdt } from "@advance-ecommerce/validators";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "../strings";
import { B2B_PORTAL_STRINGS } from "./strings";
import type {
  B2bPortalDeliveryPrefill,
  B2bPortalShippingEstimate,
} from "@/b2b/portal";

const INPUT_CLASS =
  "mt-1 h-11 w-full rounded-lg border border-border bg-card px-3 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-ring focus:ring-2 focus:ring-ring/30";

export default function QuotationActions({
  quotationId,
  mode,
  prefill,
  shippingEstimate,
  acceptedExpiresAt,
}: {
  quotationId: string;
  mode: "SENT" | "ACCEPTED";
  prefill: B2bPortalDeliveryPrefill;
  shippingEstimate: B2bPortalShippingEstimate | null;
  acceptedExpiresAt?: string | null;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const w = pick(locale, B2B_PORTAL_STRINGS);
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acceptedOrderNo, setAcceptedOrderNo] = useState<string | null>(null);
  const [contactName, setContactName] = useState(prefill.name);
  const [contactPhone, setContactPhone] = useState(prefill.phone);
  const [division, setDivision] = useState(prefill.address?.division ?? "");
  const [district, setDistrict] = useState(prefill.address?.district ?? "");
  const [upazila, setUpazila] = useState(prefill.address?.upazila ?? "");
  const [union, setUnion] = useState(prefill.address?.union ?? "");
  const [addressLine, setAddressLine] = useState(prefill.address?.addressLine ?? "");

  async function act(kind: "accept" | "decline") {
    setBusy(kind);
    setError(null);
    try {
      const body =
        kind === "accept"
          ? {
              contactName: contactName.trim(),
              contactPhone: contactPhone.trim(),
              address: {
                division: division.trim(),
                district: district.trim(),
                upazila: upazila.trim(),
                ...(union.trim() ? { union: union.trim() } : {}),
                addressLine: addressLine.trim(),
              },
            }
          : {};
      const res = await fetch(
        `/api/v1/public/account/b2b/quotations/${encodeURIComponent(quotationId)}/${kind}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | { data?: { orderNo?: string }; error?: { message?: string } }
        | null;
      if (!res.ok) {
        setError(payload?.error?.message ?? s.b2bGenericError);
        // A refused first accept leaves the quotation ACCEPTED —
        // refresh so the retry/withdraw form replaces this one.
        router.refresh();
        return;
      }
      if (kind === "accept" && payload?.data?.orderNo) {
        setAcceptedOrderNo(payload.data.orderNo);
      }
      router.refresh();
    } catch {
      setError(s.b2bNetworkError);
    } finally {
      setBusy(null);
    }
  }

  if (acceptedOrderNo) {
    return (
      <p className="text-sm leading-6 text-text-main" role="status">
        {s.b2bOrderCreated}{" "}
        <a
          href={`/track?orderNo=${encodeURIComponent(acceptedOrderNo)}`}
          className="font-semibold text-primary-strong hover:underline"
        >
          {acceptedOrderNo}
        </a>{" "}
        {s.b2bOrderCreatedSuffix}
      </p>
    );
  }

  const confirmLine = shippingEstimate
    ? shippingEstimate.grandTotalPoisha !== null
      ? interpolate(w.acceptConfirmGrand, {
          total: formatBdt(shippingEstimate.grandTotalPoisha),
        })
      : shippingEstimate.grandTotalMinPoisha !== null &&
          shippingEstimate.grandTotalMaxPoisha !== null
        ? interpolate(w.acceptConfirmGrandRange, {
            min: formatBdt(shippingEstimate.grandTotalMinPoisha),
            max: formatBdt(shippingEstimate.grandTotalMaxPoisha),
          })
        : null
    : null;

  return (
    <div>
      {mode === "ACCEPTED" ? (
        <p
          className="rounded-lg bg-warning-soft px-3 py-2 text-sm leading-6 text-warning-solid"
          role="alert"
        >
          {w.acceptedPending}
          {acceptedExpiresAt
            ? ` ${interpolate(w.acceptedExpires, { date: acceptedExpiresAt })}`
            : ""}
        </p>
      ) : null}
      <fieldset className="mt-3">
        <legend className="text-sm font-semibold text-text-main">
          {w.deliveryHeading}
        </legend>
        <p className="mt-1 text-xs leading-5 text-text-muted">
          {prefill.addressBasis === "saved_address"
            ? w.addressPrefilledSaved
            : prefill.addressBasis === "last_order"
              ? w.addressPrefilledLastOrder
              : w.addressRequiredHint}
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-text-muted">
            {w.contactName}
            <input
              className={INPUT_CLASS}
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              autoComplete="name"
              required
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {w.contactPhone}
            <input
              className={INPUT_CLASS}
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              autoComplete="tel"
              inputMode="tel"
              required
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {w.division}
            <input
              className={INPUT_CLASS}
              value={division}
              onChange={(e) => setDivision(e.target.value)}
              required
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {w.district}
            <input
              className={INPUT_CLASS}
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
              required
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {w.upazila}
            <input
              className={INPUT_CLASS}
              value={upazila}
              onChange={(e) => setUpazila(e.target.value)}
              required
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {w.unionOptional}
            <input
              className={INPUT_CLASS}
              value={union}
              onChange={(e) => setUnion(e.target.value)}
            />
          </label>
          <label className="block text-xs font-medium text-text-muted sm:col-span-2">
            {w.addressLine}
            <input
              className={INPUT_CLASS}
              value={addressLine}
              onChange={(e) => setAddressLine(e.target.value)}
              autoComplete="street-address"
              required
              minLength={5}
            />
          </label>
        </div>
      </fieldset>
      {confirmLine ? (
        <p className="mt-3 text-sm font-semibold leading-6 text-text-main">
          {confirmLine}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => act("accept")}
          disabled={busy !== null}
          className="min-h-11 rounded-lg bg-primary-strong px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-60"
        >
          {busy === "accept"
            ? s.b2bAccepting
            : mode === "ACCEPTED"
              ? w.retryConvert
              : s.b2bAccept}
        </button>
        <button
          type="button"
          onClick={() => act("decline")}
          disabled={busy !== null}
          className="min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold text-text-main hover:bg-surface-2 disabled:opacity-60"
        >
          {busy === "decline"
            ? s.b2bDeclining
            : mode === "ACCEPTED"
              ? w.withdraw
              : s.b2bDecline}
        </button>
      </div>
      {error ? (
        <p className="mt-2 text-sm leading-6 text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
