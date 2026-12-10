"use client";

/**
 * Vendor profile edit (Phase 4): shop name, logo (upload/URL), slug
 * (unique, 30-day cooldown enforced server-side), description bn/en,
 * address, payout method/account (money write — both flags).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import {
  apiErrorMessage, cardClass, errorClass, ghostBtn, inputClass, labelClass, okClass, primaryBtn,
} from "../_strings";
import { uploadVendorFile } from "../_upload";

export interface VendorProfileData {
  shopName: string;
  slug: string | null;
  logoUrl: string | null;
  descriptionBn: string | null;
  descriptionEn: string | null;
  addressLine: string | null;
  district: string | null;
  division: string | null;
  payoutMethod: string | null;
  payoutAccountNote: string | null;
}

const T = {
  bn: {
    title: "প্রোফাইল", shopName: "দোকানের নাম", slug: "দোকানের ঠিকানা (slug)",
    slugHint: "ছোট হাতের ইংরেজি অক্ষর, সংখ্যা ও হাইফেন। ৩০ দিনে একবার বদলানো যায়; পুরনো ঠিকানা থেকে রিডাইরেক্ট হবে না।",
    logo: "লোগো", uploadLogo: "লোগো আপলোড", logoUrl: "লোগোর URL",
    descBn: "দোকানের বিবরণ (বাংলা)", descEn: "দোকানের বিবরণ (ইংরেজি)",
    address: "ঠিকানা", district: "জেলা", division: "বিভাগ",
    payoutMethod: "পে-আউট মাধ্যম", payoutAccount: "পে-আউট অ্যাকাউন্ট",
    save: "সংরক্ষণ করুন", busy: "সংরক্ষণ হচ্ছে…", uploading: "আপলোড হচ্ছে…",
    done: "প্রোফাইল সংরক্ষিত হয়েছে।", failed: "সংরক্ষণ করা যায়নি — আবার চেষ্টা করুন।",
    bkash: "বিকাশ", nagad: "নগদ", bank: "ব্যাংক", none: "নির্বাচন করুন",
  },
  en: {
    title: "Profile", shopName: "Shop name", slug: "Shop slug",
    slugHint: "Lowercase letters, digits and hyphens. Can change once every 30 days; the old slug does not redirect.",
    logo: "Logo", uploadLogo: "Upload logo", logoUrl: "Logo URL",
    descBn: "Shop description (Bangla)", descEn: "Shop description (English)",
    address: "Address", district: "District", division: "Division",
    payoutMethod: "Payout method", payoutAccount: "Payout account",
    save: "Save", busy: "Saving…", uploading: "Uploading…",
    done: "Profile saved.", failed: "Could not save — try again.",
    bkash: "bKash", nagad: "Nagad", bank: "Bank", none: "Select",
  },
};

export default function VendorProfileForm({ profile }: { profile: VendorProfileData }) {
  const router = useRouter();
  const { locale } = useLocale();
  const t = pick(locale, T);
  const [form, setForm] = useState({
    shopName: profile.shopName,
    slug: profile.slug ?? "",
    logoUrl: profile.logoUrl ?? "",
    descriptionBn: profile.descriptionBn ?? "",
    descriptionEn: profile.descriptionEn ?? "",
    addressLine: profile.addressLine ?? "",
    district: profile.district ?? "",
    division: profile.division ?? "",
    payoutMethod: profile.payoutMethod ?? "",
    payoutAccountNote: profile.payoutAccountNote ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onLogo(file: File | null) {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const asset = await uploadVendorFile("logo", file, locale);
      setForm((f) => ({ ...f, logoUrl: asset.url }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failed);
    } finally { setBusy(false); }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setDone(false); setBusy(true);
    try {
      const res = await fetch("/api/v1/public/vendor/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          shopName: form.shopName,
          ...(form.slug.trim() ? { slug: form.slug.trim() } : {}),
          logoUrl: form.logoUrl || null,
          descriptionBn: form.descriptionBn || null,
          descriptionEn: form.descriptionEn || null,
          addressLine: form.addressLine || null,
          district: form.district || null,
          division: form.division || null,
          payoutMethod: form.payoutMethod || null,
          payoutAccountNote: form.payoutAccountNote || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(apiErrorMessage(body, locale, t.failed)); return; }
      setDone(true);
      router.refresh();
    } catch { setError(t.failed); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={onSubmit} className={`${cardClass} space-y-4`}>
      <h2 className="font-display text-lg font-bold text-text-main">{t.title}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={labelClass}>{t.shopName}
          <input className={inputClass} value={form.shopName} required maxLength={120}
            onChange={(e) => setForm({ ...form, shopName: e.target.value })} />
        </label>
        <label className={labelClass}>{t.slug}
          <input className={inputClass} value={form.slug} maxLength={48} placeholder="my-shop"
            onChange={(e) => setForm({ ...form, slug: e.target.value })} />
          <span className="mt-1 block text-xs font-normal text-text-muted">{t.slugHint}</span>
        </label>
      </div>

      <div>
        <p className={labelClass}>{t.logo}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {form.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={form.logoUrl} alt="" className="h-16 w-16 rounded-2xl border border-border object-cover" />
          ) : null}
          <label className={`${ghostBtn} cursor-pointer`}>
            {busy ? t.uploading : t.uploadLogo}
            <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="sr-only"
              onChange={(e) => { void onLogo(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          </label>
        </div>
        <input className={inputClass} value={form.logoUrl} placeholder={t.logoUrl} aria-label={t.logoUrl}
          onChange={(e) => setForm({ ...form, logoUrl: e.target.value })} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className={labelClass}>{t.descBn}
          <textarea className={inputClass} rows={3} value={form.descriptionBn}
            onChange={(e) => setForm({ ...form, descriptionBn: e.target.value })} />
        </label>
        <label className={labelClass}>{t.descEn}
          <textarea className={inputClass} rows={3} value={form.descriptionEn}
            onChange={(e) => setForm({ ...form, descriptionEn: e.target.value })} />
        </label>
        <label className={labelClass}>{t.address}
          <input className={inputClass} value={form.addressLine}
            onChange={(e) => setForm({ ...form, addressLine: e.target.value })} />
        </label>
        <label className={labelClass}>{t.district}
          <input className={inputClass} value={form.district}
            onChange={(e) => setForm({ ...form, district: e.target.value })} />
        </label>
        <label className={labelClass}>{t.division}
          <input className={inputClass} value={form.division}
            onChange={(e) => setForm({ ...form, division: e.target.value })} />
        </label>
        <label className={labelClass}>{t.payoutMethod}
          <select className={inputClass} value={form.payoutMethod}
            onChange={(e) => setForm({ ...form, payoutMethod: e.target.value })}>
            <option value="">{t.none}</option>
            <option value="BKASH">{t.bkash}</option>
            <option value="NAGAD">{t.nagad}</option>
            <option value="BANK">{t.bank}</option>
          </select>
        </label>
        <label className={labelClass}>{t.payoutAccount}
          <input className={inputClass} value={form.payoutAccountNote} maxLength={200}
            onChange={(e) => setForm({ ...form, payoutAccountNote: e.target.value })} />
        </label>
      </div>

      {error ? <p role="alert" className={errorClass}>{error}</p> : null}
      {done ? <p role="status" className={okClass}>{t.done}</p> : null}
      <button type="submit" className={primaryBtn} disabled={busy}>
        {busy ? t.busy : t.save}
      </button>
    </form>
  );
}
