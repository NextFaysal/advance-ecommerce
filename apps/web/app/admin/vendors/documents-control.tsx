"use client";

/**
 * Vendor KYC documents control (schema wave 2) — per-vendor, inside
 * the admin vendors page KYC section. Staff RECORD documents the
 * store received out-of-band (kind + file name + optional note) and
 * verify / reject them; the vendor sees the same records in their
 * portal.
 *
 * Wave M9: staff can also UPLOAD the actual file. It goes through
 * the media library as a PRIVATE asset (folder "vendor-kyc") and is
 * then linked here by asset id — the record's storageKey comes from
 * the asset, and downloads (here and in the vendor portal) resolve
 * through /api/v1/media/private/<assetId>, authorized per request.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { uploadFilesToLibrary } from "@/media/upload-client";
import {
  vendorDocumentKindLabel,
  vendorDocumentStatusLabel,
  type VendorDocumentView,
} from "@/vendors/documents";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { VENDORS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

export default function VendorDocumentsControl({ vendorId, canManage = true }: { vendorId: string; canManage?: boolean }) {
  const { locale } = useLocale();
  const s = pick(locale, VENDORS_STRINGS);
  const [docs, setDocs] = useState<VendorDocumentView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState("TRADE_LICENSE");
  const [fileName, setFileName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/admin/vendors/${vendorId}/documents`);
      const body = (await res.json().catch(() => ({}))) as {
        data?: { documents?: VendorDocumentView[] };
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(apiErrorText(body.error, locale, s.docsLoadFailed));
        return;
      }
      setDocs(body.data?.documents ?? []);
    } catch {
      setError(s.docsLoadFailed);
    }
  }, [vendorId, locale, s.docsLoadFailed]);

  useEffect(() => {
    void load();
  }, [load]);

  async function record(e: React.FormEvent) {
    e.preventDefault();
    if (!fileName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/vendors/${vendorId}/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, fileName: fileName.trim(), note: note.trim() || undefined }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) setError(apiErrorText(body.error, locale, s.docsRecordFailed));
      else {
        setFileName("");
        setNote("");
        await load();
      }
    } catch {
      setError(s.docsRecordFailed);
    } finally {
      setBusy(false);
    }
  }

  // Wave M9: upload the received file as a PRIVATE media asset,
  // then link it as a document of the selected kind. Two honest
  // steps — if the link POST fails after a successful upload, the
  // file simply stays in the library (private, folder vendor-kyc)
  // and the error says the upload itself failed to register here.
  async function uploadFile(file: File) {
    setUploading(true);
    setError(null);
    try {
      const [result] = await uploadFilesToLibrary([file], {
        folder: "vendor-kyc",
        visibility: "private",
      });
      if (!result || !result.ok || !result.asset) {
        setError(result?.error ?? s.docsUploadFailed);
        return;
      }
      const res = await fetch(`/api/v1/admin/vendors/${vendorId}/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind,
          mediaAssetId: result.asset.id,
          note: note.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) setError(apiErrorText(body.error, locale, s.docsUploadFailed));
      else {
        setNote("");
        await load();
      }
    } catch {
      setError(s.docsUploadFailed);
    } finally {
      setUploading(false);
    }
  }

  async function decide(doc: VendorDocumentView, status: "VERIFIED" | "REJECTED" | "PENDING") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/vendors/${vendorId}/documents`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documentId: doc.id, status }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) setError(apiErrorText(body.error, locale, s.docsUpdateFailed));
      else await load();
    } catch {
      setError(s.docsUpdateFailed);
    } finally {
      setBusy(false);
    }
  }

  const inputCls = "min-h-11 rounded-xl border border-border bg-card px-3 py-2 text-sm text-text-main shadow-xs";

  return (
    <div>
      <p className="text-sm font-medium text-text-main">{s.docsTitle}</p>
      <p className="mt-0.5 text-xs leading-5 text-text-muted">
        {s.docsDesc}
      </p>
      {error ? (
        <p role="alert" className="mt-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>
      ) : null}
      {docs.length === 0 ? (
        <p className="mt-2 text-xs text-text-muted">{s.noDocs}</p>
      ) : (
        <ul className="mt-2 space-y-1.5 text-sm">
          {docs.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/50 bg-surface-2/40 px-3 py-2">
              <span className="min-w-0 text-text-main">
                {vendorDocumentKindLabel(doc.kind, locale)} — {doc.fileName}
                <span className="block text-xs text-text-muted">
                  {vendorDocumentStatusLabel(doc.status, locale)}
                  {doc.note ? ` · ${doc.note}` : ""}
                </span>
              </span>
              <span className="flex shrink-0 gap-1.5">
                {doc.mediaAssetId ? (
                  <a
                    href={`/api/v1/media/private/${doc.mediaAssetId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center rounded-lg bg-surface-2 px-3 py-2 text-xs font-semibold text-text-main shadow-xs ring-1 ring-border"
                  >
                    {s.docsDownload}
                  </a>
                ) : null}
                {canManage ? (<>
                <button
                  type="button"
                  disabled={busy || doc.status === "VERIFIED"}
                  onClick={() => void decide(doc, "VERIFIED")}
                  className="inline-flex min-h-11 items-center rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-xs disabled:opacity-50"
                >
                  {s.verify}
                </button>
                <button
                  type="button"
                  disabled={busy || doc.status === "REJECTED"}
                  onClick={() => void decide(doc, "REJECTED")}
                  className="inline-flex min-h-11 items-center rounded-lg bg-danger px-3 py-2 text-xs font-semibold text-white shadow-xs disabled:opacity-50 dark:bg-rose-600"
                >
                  {s.reject}
                </button>
                </>) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canManage ? (<>
      <form onSubmit={record} className="mt-3 flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="text-xs font-medium text-text-main">{s.kindLabel}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={`mt-1 block ${inputCls}`}>
            <option value="TRADE_LICENSE">{s.kindTrade}</option>
            <option value="NID">NID</option>
            <option value="TIN">TIN</option>
            <option value="OTHER">{s.kindOther}</option>
          </select>
        </label>
        <label className="block flex-1">
          <span className="text-xs font-medium text-text-main">{s.fileNameLabel}</span>
          <input
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            placeholder={s.fileNamePlaceholder}
            maxLength={200}
            required
            className={`mt-1 block w-full ${inputCls}`}
          />
        </label>
        <label className="block flex-1">
          <span className="text-xs font-medium text-text-main">{s.noteOptional}</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={s.notePlaceholderDoc}
            maxLength={500}
            className={`mt-1 block w-full ${inputCls}`}
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center rounded-xl bg-primary-strong px-4 py-2 text-sm font-semibold text-white shadow-xs disabled:opacity-60"
        >
          {s.recordBtn}
        </button>
      </form>
      <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border/50 pt-3">
        <label className="block">
          <span className="text-xs font-medium text-text-main">{s.docsUploadLabel}</span>
          <input
            ref={uploadInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void uploadFile(file);
            }}
          />
          <button
            type="button"
            disabled={uploading || busy}
            onClick={() => uploadInputRef.current?.click()}
            className="mt-1 inline-flex min-h-11 items-center rounded-xl bg-surface-2 px-4 py-2 text-sm font-semibold text-text-main shadow-xs ring-1 ring-border disabled:opacity-60"
          >
            {uploading ? s.docsUploading : s.docsUploadBtn}
          </button>
        </label>
      </div>
      </>) : null}
    </div>
  );
}
