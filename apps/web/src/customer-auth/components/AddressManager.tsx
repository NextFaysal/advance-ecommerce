"use client";

/**
 * Saved-address manager for /account (logged-in state). Receives the
 * address list as plain data from the server page; add/edit/delete go
 * through /api/v1/public/account/addresses[/id] and the page
 * re-renders on success (router.refresh) — no address state is
 * duplicated on the client. CRM W7: edit (PATCH) reuses the add form.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { AccountAddress } from "../auth";
import { useLocale } from "@/i18n/LocaleProvider";

const STRINGS = {
  bn: {
    empty: "{t.empty}",
    address: "ঠিকানা",
    defaultBadge: "ডিফল্ট",
    edit: "সম্পাদনা",
    remove: "মুছুন",
    addFailed: "ঠিকানা যোগ করা যায়নি। আবার চেষ্টা করুন।",
    editFailed: "ঠিকানা সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন।",
    removeFailed: "ঠিকানাটি মোছা যায়নি। আবার চেষ্টা করুন।",
    network: "ইন্টারনেট সংযোগে সমস্যা হয়েছে। আবার চেষ্টা করুন।",
    label: "নাম/লেবেল (ঐচ্ছিক)",
    labelPlaceholder: "যেমন: বাসা, অফিস",
    division: "বিভাগ *",
    district: "জেলা *",
    upazila: "উপজেলা/থানা *",
    union: "ইউনিয়ন (ঐচ্ছিক)",
    line: "বিস্তারিত ঠিকানা *",
    makeDefault: "এটিকে ডিফল্ট ঠিকানা করুন",
    wait: "অপেক্ষা করুন…",
    addSubmit: "ঠিকানা যোগ করুন",
    editSubmit: "পরিবর্তন সংরক্ষণ করুন",
    cancel: "বাতিল",
    addNew: "+ নতুন ঠিকানা যোগ করুন",
  },
  en: {
    empty: "No saved addresses. Checkout addresses are not added here automatically — add one below if you like.",
    address: "Address",
    defaultBadge: "Default",
    edit: "Edit",
    remove: "Delete",
    addFailed: "Could not add the address. Please try again.",
    editFailed: "Could not save the address. Please try again.",
    removeFailed: "Could not delete the address. Please try again.",
    network: "Network problem. Please try again.",
    label: "Name/label (optional)",
    labelPlaceholder: "e.g. Home, Office",
    division: "Division *",
    district: "District *",
    upazila: "Upazila/Thana *",
    union: "Union (optional)",
    line: "Detailed address *",
    makeDefault: "Make this the default address",
    wait: "Please wait…",
    addSubmit: "Add address",
    editSubmit: "Save changes",
    cancel: "Cancel",
    addNew: "+ Add a new address",
  },
} as const;

const inputCls =
  "h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-sm text-text-main outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30";
const labelCls = "mb-1.5 block text-sm font-medium text-text-main";

export default function AddressManager({ addresses }: { addresses: AccountAddress[] }) {
  const router = useRouter();
  const { locale } = useLocale();
  const t = STRINGS[locale === "en" ? "en" : "bn"];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    label: "",
    division: "",
    district: "",
    upazila: "",
    union: "",
    addressLine: "",
    isDefault: false,
  });

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function startEdit(a: AccountAddress) {
    setEditingId(a.id);
    setForm({
      label: a.label ?? "",
      division: a.division,
      district: a.district,
      upazila: a.upazila,
      union: a.union ?? "",
      addressLine: a.addressLine,
      isDefault: a.isDefault,
    });
    setShowForm(true);
    setError(null);
  }

  async function addAddress(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        editingId ? `/api/v1/public/account/addresses/${editingId}` : "/api/v1/public/account/addresses",
        {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: form.label || undefined,
          division: form.division,
          district: form.district,
          upazila: form.upazila,
          union: form.union || undefined,
          addressLine: form.addressLine,
          isDefault: form.isDefault,
        }),
        },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(json?.error?.message ?? (editingId ? t.editFailed : t.addFailed));
      } else {
        setShowForm(false);
        setEditingId(null);
        setForm({ label: "", division: "", district: "", upazila: "", union: "", addressLine: "", isDefault: false });
        router.refresh();
      }
    } catch {
      setError(t.network);
    }
    setBusy(false);
  }

  async function removeAddress(id: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/public/account/addresses/${id}`, { method: "DELETE" });
      if (!res.ok) {
        setError(t.removeFailed);
      } else {
        router.refresh();
      }
    } catch {
      setError(t.network);
    }
    setBusy(false);
  }

  return (
    <div>
      {addresses.length === 0 && !showForm ? (
        <p className="text-sm leading-6 text-text-muted">
          {t.empty}
        </p>
      ) : null}

      <ul className="space-y-3">
        {addresses.map((a) => (
          <li key={a.id} className="rounded-xl border border-border bg-bg-app px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-text-main">
                  {a.label ?? t.address}
                  {a.isDefault ? (
                    <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong">{t.defaultBadge}</span>
                  ) : null}
                </p>
                <p className="mt-1 text-sm leading-6 text-text-muted">
                  {a.addressLine}, {a.upazila}, {a.district}, {a.division}
                  {a.union ? `, ${a.union}` : ""}
                </p>
              </div>
              <span className="flex shrink-0 gap-1">
                <button
                  type="button"
                  onClick={() => startEdit(a)}
                  disabled={busy}
                  className="min-h-[44px] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-primary-strong transition hover:bg-secondary disabled:opacity-60"
                >
                  {t.edit}
                </button>
                <button
                  type="button"
                  onClick={() => removeAddress(a.id)}
                  disabled={busy}
                  className="min-h-[44px] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 disabled:opacity-60"
                >
                  {t.remove}
                </button>
              </span>
            </div>
          </li>
        ))}
      </ul>

      {error ? (
        <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600">{error}</p>
      ) : null}

      {showForm ? (
        <form onSubmit={addAddress} className="mt-4 space-y-4 rounded-xl border border-border p-4">
          <div>
            <label className={labelCls} htmlFor="addr-label">{t.label}</label>
            <input id="addr-label" className={inputCls} value={form.label} onChange={(e) => set("label", e.target.value)} placeholder={t.labelPlaceholder} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="addr-division">{t.division}</label>
              <input id="addr-division" className={inputCls} value={form.division} onChange={(e) => set("division", e.target.value)} required placeholder="যেমন: ঢাকা" />
            </div>
            <div>
              <label className={labelCls} htmlFor="addr-district">{t.district}</label>
              <input id="addr-district" className={inputCls} value={form.district} onChange={(e) => set("district", e.target.value)} required placeholder="যেমন: ঢাকা" />
            </div>
            <div>
              <label className={labelCls} htmlFor="addr-upazila">{t.upazila}</label>
              <input id="addr-upazila" className={inputCls} value={form.upazila} onChange={(e) => set("upazila", e.target.value)} required placeholder="যেমন: মিরপুর" />
            </div>
            <div>
              <label className={labelCls} htmlFor="addr-union">{t.union}</label>
              <input id="addr-union" className={inputCls} value={form.union} onChange={(e) => set("union", e.target.value)} />
            </div>
          </div>
          <div>
            <label className={labelCls} htmlFor="addr-line">{t.line}</label>
            <input id="addr-line" className={inputCls} value={form.addressLine} onChange={(e) => set("addressLine", e.target.value)} required placeholder="বাসা/হোল্ডিং, রোড, এলাকা" />
          </div>
          <label className="flex items-center gap-2 text-sm text-text-main">
            <input type="checkbox" className="h-4 w-4 rounded border-border accent-primary" checked={form.isDefault} onChange={(e) => set("isDefault", e.target.checked)} />
            {t.makeDefault}
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="brand-gradient h-11 rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60">
              {busy ? t.wait : editingId ? t.editSubmit : t.addSubmit}
            </button>
            <button type="button" onClick={() => { setShowForm(false); setEditingId(null); }} className="h-11 rounded-xl border border-border px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2">
              {t.cancel}
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => { setEditingId(null); setForm({ label: "", division: "", district: "", upazila: "", union: "", addressLine: "", isDefault: false }); setShowForm(true); }}
          className="mt-4 h-11 rounded-xl border border-border bg-card px-4 text-sm font-semibold text-primary-strong transition hover:bg-secondary"
        >
          {t.addNew}
        </button>
      )}
    </div>
  );
}
