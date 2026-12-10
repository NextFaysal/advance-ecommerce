"use client";

/**
 * KYC self-upload (Phase 4): file -> private media upload -> link as
 * VendorDocument (PENDING) -> KYC moves to PENDING. Documents are
 * never public: downloads go through the authenticated private
 * route. Re-upload is always available (new document, staff review).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { vendorDocumentKindLabel, vendorDocumentStatusLabel, type VendorDocumentKind, type VendorDocumentStatusValue } from "@/vendors/documents";
import { vendorKycStatusLabel, type VendorKycStatus } from "@/vendors/kyc";
import {
  apiErrorMessage, cardClass, errorClass, inputClass, labelClass, okClass, primaryBtn,
} from "../_strings";
import { uploadVendorFile } from "../_upload";

export interface KycDocumentItem {
  id: string;
  kind: string;
  fileName: string;
  status: string;
  note: string | null;
  createdAt: string;
  downloadUrl: string | null;
}

const T = {
  bn: {
    title: "KYC যাচাই", state: "অবস্থা", staffNote: "স্টাফের নোট", submitted: "জমা",
    explain: "KYC মানে আপনার দোকানের কাগজপত্র (ট্রেড লাইসেন্স, NID, ব্যাংক তথ্য) যাচাই। ফাইলগুলো private হিসেবে থাকে — শুধু আপনি ও স্টোরের স্টাফ দেখতে পারেন, কোনো পাবলিক লিংক তৈরি হয় না।",
    documents: "আমার কাগজপত্র", noDocs: "এখনো কোনো কাগজপত্র আপলোড করা হয়নি।",
    download: "ডাউনলোড", kind: "কাগজপত্রের ধরন", file: "ফাইল (ছবি বা PDF)",
    upload: "আপলোড করে জমা দিন", uploading: "আপলোড হচ্ছে…",
    done: "কাগজপত্র জমা হয়েছে — স্টাফ যাচাই করে অবস্থা আপডেট করবেন।",
    failed: "আপলোড করা যায়নি — আবার চেষ্টা করুন।", pickFile: "আগে একটি ফাইল বেছে নিন।",
    bankNote: "ব্যাংক ডকুমেন্ট (চেক/স্টেটমেন্ট)", other: "অন্যান্য",
  },
  en: {
    title: "KYC Verification", state: "Status", staffNote: "Staff note", submitted: "Submitted",
    explain: "KYC verifies your shop documents (trade licence, NID, bank details). Files stay private — only you and store staff can see them; no public link is ever created.",
    documents: "My documents", noDocs: "No documents uploaded yet.",
    download: "Download", kind: "Document type", file: "File (image or PDF)",
    upload: "Upload and submit", uploading: "Uploading…",
    done: "Document submitted — staff will verify it and update the status.",
    failed: "Upload failed — try again.", pickFile: "Choose a file first.",
    bankNote: "Bank document (cheque/statement)", other: "Other",
  },
};

const KINDS: { value: string; note?: string }[] = [
  { value: "TRADE_LICENSE" },
  { value: "NID" },
  { value: "TIN" },
  { value: "OTHER", note: "bank" },
  { value: "OTHER" },
];

export default function VendorKycClient({
  status, note, submittedAt, documents,
}: {
  status: string;
  note: string | null;
  submittedAt: string | null;
  documents: KycDocumentItem[];
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const t = pick(locale, T);
  const [kindIdx, setKindIdx] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setDone(false);
    if (!file) { setError(t.pickFile); return; }
    setBusy(true);
    try {
      const asset = await uploadVendorFile("kyc", file, locale);
      const chosen = KINDS[kindIdx];
      const res = await fetch("/api/v1/public/vendor/kyc/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: chosen.value,
          mediaAssetId: asset.id,
          note: chosen.note === "bank" ? "Bank document" : null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(apiErrorMessage(body, locale, t.failed)); return; }
      setDone(true); setFile(null);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failed);
    } finally { setBusy(false); }
  }

  return (
    <section className={cardClass}>
      <h2 className="font-display text-lg font-bold text-text-main">{t.title}</h2>
      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex gap-2">
          <dt className="text-text-muted">{t.state}:</dt>
          <dd className="font-semibold text-text-main">
            {vendorKycStatusLabel(status as VendorKycStatus, locale)}
          </dd>
        </div>
        {note ? (
          <div className="flex gap-2">
            <dt className="text-text-muted">{t.staffNote}:</dt>
            <dd className="text-text-main">{note}</dd>
          </div>
        ) : null}
        {submittedAt ? (
          <div className="flex gap-2">
            <dt className="text-text-muted">{t.submitted}:</dt>
            <dd className="text-text-main">{submittedAt.slice(0, 10)}</dd>
          </div>
        ) : null}
      </dl>
      <p className="mt-3 text-sm leading-6 text-text-muted">{t.explain}</p>

      <h3 className="mt-6 font-display text-base font-bold text-text-main">{t.documents}</h3>
      {documents.length === 0 ? (
        <p className="mt-2 text-sm text-text-muted">{t.noDocs}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border text-sm">
          {documents.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span className="min-w-0 text-text-main">
                {vendorDocumentKindLabel(doc.kind as VendorDocumentKind, locale)}
                <span className="block text-xs text-text-muted">
                  {doc.fileName} · {doc.createdAt.slice(0, 10)}
                  {doc.note ? ` · ${doc.note}` : ""}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {doc.downloadUrl ? (
                  <a href={doc.downloadUrl} target="_blank" rel="noreferrer"
                    className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-600 underline dark:text-brand-400">
                    {t.download}
                  </a>
                ) : null}
                <span className="font-medium text-text-main">
                  {vendorDocumentStatusLabel(doc.status as VendorDocumentStatusValue, locale)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={onSubmit} className="mt-6 space-y-3 border-t border-border pt-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={labelClass}>{t.kind}
            <select className={inputClass} value={kindIdx} onChange={(e) => setKindIdx(Number(e.target.value))}>
              {KINDS.map((k, i) => (
                <option key={i} value={i}>
                  {k.note === "bank" ? t.bankNote : vendorDocumentKindLabel(k.value as VendorDocumentKind, locale)}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClass}>{t.file}
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf"
              className={`${inputClass} file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-1 file:text-sm file:font-medium dark:file:bg-brand-950`}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        {error ? <p role="alert" className={errorClass}>{error}</p> : null}
        {done ? <p role="status" className={okClass}>{t.done}</p> : null}
        <button type="submit" className={primaryBtn} disabled={busy}>
          {busy ? t.uploading : t.upload}
        </button>
      </form>
    </section>
  );
}
