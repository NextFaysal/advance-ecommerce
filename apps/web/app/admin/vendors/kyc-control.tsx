"use client";

/**
 * Admin vendor KYC control (ADV-13) — per-vendor status select +
 * staff note, saved via PATCH /api/v1/admin/vendors/[id]/kyc.
 * The note is what the vendor sees in their portal; the API
 * requires one for DOCUMENTS_REQUESTED / REJECTED.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { STAFF_KYC_TARGETS, vendorKycStatusLabel, type VendorKycStatus } from "@/vendors/kyc";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { VENDORS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";



export default function KycControl({
  vendorId,
  shopName,
  initialStatus,
  initialNote,
}: {
  vendorId: string;
  shopName: string;
  initialStatus: VendorKycStatus;
  initialNote: string | null;
}) {
  const { locale } = useLocale();
  const s = pick(locale, VENDORS_STRINGS);
  const TARGET_LABEL: Record<string, string> = { DOCUMENTS_REQUESTED: s.targetDocs, VERIFIED: s.targetVerified, REJECTED: s.targetRejected };
  const router = useRouter();
  const [status, setStatus] = useState<VendorKycStatus>(initialStatus);
  const [target, setTarget] = useState<string>("DOCUMENTS_REQUESTED");
  const [note, setNote] = useState(initialNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSave() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/v1/admin/vendors/${vendorId}/kyc`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: target, note: note.trim() ? note.trim() : null }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        data?: { kyc?: { status?: VendorKycStatus } };
      };
      if (!res.ok) {
        setError(apiErrorText(body.error, locale, s.saveFailed));
        return;
      }
      if (body.data?.kyc?.status) setStatus(body.data.kyc.status);
      setSaved(true);
      router.refresh();
    } catch {
      setError(s.saveFailedConn);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-text-main">{shopName}</span>
        <span className="rounded-full border border-border/60 bg-surface-2 px-2 py-0.5 text-xs text-text-muted">
          {interpolate(s.kycCurrent, { status: vendorKycStatusLabel(status, locale) })}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="text-xs text-text-muted">{s.decision}</span>
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="mt-0.5 block min-h-11 rounded-xl border border-border bg-card px-3 py-2 text-sm text-text-main shadow-xs"
          >
            {STAFF_KYC_TARGETS.map((t) => (
              <option key={t} value={t}>
                {TARGET_LABEL[t] ?? t}
              </option>
            ))}
          </select>
        </label>
        <label className="block min-w-56 flex-1">
          <span className="text-xs text-text-muted">{s.noteVendorVisible}</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={s.notePlaceholder}
            className="mt-0.5 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-text-main shadow-xs"
          />
        </label>
        <button
          type="button"
          onClick={onSave}
          disabled={busy}
          className="inline-flex min-h-11 items-center rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-brand-700 disabled:opacity-60"
        >
          {busy ? s.saving : s.save}
        </button>
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      {saved ? <p role="status" className="mt-2 text-sm text-brand-700 dark:text-brand-300">{s.saved}</p> : null}
    </div>
  );
}
