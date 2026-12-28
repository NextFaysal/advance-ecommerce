"use client";

/**
 * Vendor product manager (Phase 4): rich create/edit form + listing
 * states. Images come from the vendor's own media library, a direct
 * upload, or a pasted URL. Editing an APPROVED listing warns that
 * material changes go back to review and pull it from sale (the
 * server enforces; stock-only syncs live).
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { formatBdt } from "@/checkout/pricing";
import {
  VENDOR_STRINGS, apiErrorMessage, cardClass, errorClass, ghostBtn,
  inputClass, labelClass, okClass, poishaToTakaInput, primaryBtn, takaToPoisha,
} from "../_strings";
import { uploadVendorFile } from "../_upload";

export interface VendorProductItem {
  id: string;
  nameBn: string;
  nameEn: string;
  sku: string;
  pricePoisha: number;
  compareAtPoisha: number | null;
  stock: number;
  weightGrams: number | null;
  descriptionBn: string | null;
  descriptionEn: string | null;
  categoryId: string | null;
  brandName: string | null;
  imageUrls: string[];
  approval: string;
  rejectionReason: string | null;
  published: boolean;
  catalogUrl: string | null;
}

export interface CategoryOption {
  id: string;
  nameBn: string;
  nameEn: string;
  parentId: string | null;
}

const T = {
  bn: {
    newProduct: "নতুন পণ্য জমা দিন", editProduct: "পণ্য সম্পাদনা", nameBn: "নাম (বাংলা)",
    nameEn: "নাম (ইংরেজি)", descBn: "বিবরণ (বাংলা)", descEn: "বিবরণ (ইংরেজি)",
    category: "ক্যাটাগরি", noCategory: "ক্যাটাগরি ছাড়া (প্রকাশের জন্য ক্যাটাগরি লাগবে)",
    brand: "ব্র্যান্ড (ঐচ্ছিক)", noBrand: "ব্র্যান্ড ছাড়া", newBrand: "নতুন ব্র্যান্ড যোগ করুন…",
    newBrandName: "নতুন ব্র্যান্ডের নাম",
    sku: "SKU", price: "দাম (টাকা)", compareAt: "আগের দাম / Compare-at (টাকা, ঐচ্ছিক)",
    stock: "স্টক", weight: "ওজন (গ্রাম, ঐচ্ছিক)", images: "ছবি",
    uploadImage: "ছবি আপলোড", library: "আমার ছবির লাইব্রেরি", imageUrl: "ছবির URL যোগ করুন",
    add: "যোগ করুন", remove: "বাদ দিন", submit: "অনুমোদনের জন্য জমা দিন",
    save: "সংরক্ষণ করুন", saveResubmit: "সংরক্ষণ করে আবার জমা দিন", cancel: "বাতিল",
    edit: "সম্পাদনা", del: "মুছুন", resubmit: "আবার জমা দিন",
    published: "প্রকাশিত", viewCatalog: "ক্যাটালগে দেখুন", reason: "কারণ",
    confirmDelete: "এই পণ্যটি মুছে ফেলবেন?",
    approvedWarn: "অনুমোদিত পণ্যের নাম/দাম/ছবি/বিবরণ বদলালে তা বিক্রি থেকে সরে আবার রিভিউতে যাবে। শুধু স্টক বদলালে তা সরাসরি লাইভ হবে।",
    done: "সংরক্ষিত হয়েছে।", pulled: "পরিবর্তনটি রিভিউতে পাঠানো হয়েছে — অনুমোদন না পাওয়া পর্যন্ত পণ্যটি বিক্রি হবে না।",
    badPrice: "সঠিক দাম লিখুন (টাকায়)।", failed: "সংরক্ষণ করা যায়নি — আবার চেষ্টা করুন।",
    uploading: "আপলোড হচ্ছে…", busy: "অপেক্ষা করুন…", empty: "এখনো কোনো পণ্য জমা দেওয়া হয়নি।",
    writeLocked: "মার্কেটপ্লেস মডিউল বন্ধ থাকায় পণ্য যোগ/সম্পাদনা করা যাচ্ছে না — শুধু দেখা যাবে।",
  },
  en: {
    newProduct: "Submit a new product", editProduct: "Edit product", nameBn: "Name (Bangla)",
    nameEn: "Name (English)", descBn: "Description (Bangla)", descEn: "Description (English)",
    category: "Category", noCategory: "No category (a category is needed to publish)",
    brand: "Brand (optional)", noBrand: "No brand", newBrand: "Add a new brand…",
    newBrandName: "New brand name",
    sku: "SKU", price: "Price (taka)", compareAt: "Compare-at price (taka, optional)",
    stock: "Stock", weight: "Weight (grams, optional)", images: "Images",
    uploadImage: "Upload image", library: "My image library", imageUrl: "Add image URL",
    add: "Add", remove: "Remove", submit: "Submit for approval",
    save: "Save", saveResubmit: "Save and resubmit", cancel: "Cancel",
    edit: "Edit", del: "Delete", resubmit: "Resubmit",
    published: "Published", viewCatalog: "View in catalog", reason: "Reason",
    confirmDelete: "Delete this product?",
    approvedWarn: "Changing the name/price/images/description of an approved listing pulls it from sale back into review. Stock-only changes go live immediately.",
    done: "Saved.", pulled: "Sent back to review — the product will not sell until it is approved again.",
    badPrice: "Enter a valid price (taka).", failed: "Could not save — try again.",
    uploading: "Uploading…", busy: "Please wait…", empty: "No products submitted yet.",
    writeLocked: "Marketplace is off, so products cannot be added or edited — view only.",
  },
};

const NEW_BRAND = "__new__";

interface FormState {
  nameBn: string; nameEn: string; descriptionBn: string; descriptionEn: string;
  categoryId: string; brand: string; newBrand: string;
  sku: string; price: string; compareAt: string;
  stock: string; weight: string; imageUrls: string[];
}

const EMPTY: FormState = {
  nameBn: "", nameEn: "", descriptionBn: "", descriptionEn: "", categoryId: "",
  brand: "", newBrand: "",
  sku: "", price: "", compareAt: "", stock: "0", weight: "", imageUrls: [],
};

export default function VendorProductManager({
  products, categories, canWrite,
}: {
  products: VendorProductItem[];
  categories: CategoryOption[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);
  const [editing, setEditing] = useState<VendorProductItem | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState<{ id: string; url: string; filename: string }[]>([]);
  const [brands, setBrands] = useState<{ name: string; slug: string }[]>([]);
  const [urlInput, setUrlInput] = useState("");

  const loadLibrary = useCallback(async () => {
    const res = await fetch("/api/v1/public/vendor/media").catch(() => null);
    if (!res?.ok) return;
    const body = (await res.json().catch(() => ({}))) as { data?: { assets?: typeof library } };
    setLibrary(body.data?.assets ?? []);
  }, []);
  useEffect(() => { void loadLibrary(); }, [loadLibrary]);
  useEffect(() => {
    // Public brand list (includes brands with no products yet):
    // { data: [{ name, slug, logoUrl, description, productCount }] }
    void fetch("/api/v1/public/brands")
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json().catch(() => ({}))) as {
          data?: { name: string; slug: string }[];
        };
        setBrands(Array.isArray(body.data) ? body.data : []);
      })
      .catch(() => {});
  }, []);

  function startCreate() {
    setEditing(null); setForm(EMPTY); setShowForm(true); setError(null); setDone(null);
  }
  function startEdit(p: VendorProductItem) {
    setEditing(p);
    setForm({
      nameBn: p.nameBn, nameEn: p.nameEn,
      descriptionBn: p.descriptionBn ?? "", descriptionEn: p.descriptionEn ?? "",
      categoryId: p.categoryId ?? "",
      brand: p.brandName ?? "", newBrand: "", sku: p.sku,
      price: poishaToTakaInput(p.pricePoisha),
      compareAt: poishaToTakaInput(p.compareAtPoisha),
      stock: String(p.stock), weight: p.weightGrams ? String(p.weightGrams) : "",
      imageUrls: [...p.imageUrls],
    });
    setShowForm(true); setError(null); setDone(null);
  }

  async function onUpload(file: File | null) {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const asset = await uploadVendorFile("product", file, locale);
      setForm((f) => ({ ...f, imageUrls: [...f.imageUrls, asset.url].slice(0, 10) }));
      void loadLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failed);
    } finally { setBusy(false); }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setDone(null);
    const pricePoisha = takaToPoisha(form.price);
    const compareAtPoisha = form.compareAt.trim() ? takaToPoisha(form.compareAt) : null;
    if (pricePoisha === null || pricePoisha <= 0 || (form.compareAt.trim() && compareAtPoisha === null)) {
      setError(t.badPrice); return;
    }
    const payload = {
      nameBn: form.nameBn, nameEn: form.nameEn,
      descriptionBn: form.descriptionBn || null, descriptionEn: form.descriptionEn || null,
      categoryId: form.categoryId || null,
      brandName: form.brand === NEW_BRAND
        ? form.newBrand.trim() || null
        : form.brand || null,
      imageUrls: form.imageUrls,
      sku: form.sku, pricePoisha, compareAtPoisha,
      stock: Math.max(0, Math.trunc(Number(form.stock) || 0)),
      weightGrams: form.weight.trim() ? Math.trunc(Number(form.weight)) : null,
    };
    setBusy(true);
    try {
      const res = await fetch(
        editing ? `/api/v1/public/vendor/products/${editing.id}` : "/api/v1/public/vendor/products",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { data?: { pulledFromSale?: boolean } };
      if (!res.ok) { setError(apiErrorMessage(body, locale, t.failed)); return; }
      setDone(body.data?.pulledFromSale ? t.pulled : t.done);
      setShowForm(false); setEditing(null); setForm(EMPTY);
      router.refresh();
    } catch { setError(t.failed); } finally { setBusy(false); }
  }

  async function act(path: string, method: string) {
    setBusy(true); setError(null); setDone(null);
    try {
      const res = await fetch(path, { method });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(apiErrorMessage(body, locale, t.failed)); return; }
      setDone(t.done); router.refresh();
    } catch { setError(t.failed); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      {!canWrite ? <p role="status" className={errorClass}>{t.writeLocked}</p> : null}
      {error ? <p role="alert" className={errorClass}>{error}</p> : null}
      {done ? <p role="status" className={okClass}>{done}</p> : null}

      <section className={cardClass}>
        {products.length === 0 ? (
          <p className="text-sm text-text-muted">{t.empty}</p>
        ) : (
          <ul className="divide-y divide-border">
            {products.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start gap-3 py-4 first:pt-0 last:pb-0">
                {p.imageUrls[0] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.imageUrls[0]} alt="" className="h-16 w-16 rounded-2xl border border-border object-cover" />
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-text-main">{locale === "en" ? p.nameEn : p.nameBn}</p>
                  <p className="text-xs text-text-muted">
                    {p.sku}{p.brandName ? ` · ${p.brandName}` : ""} · {formatBdt(p.pricePoisha)}
                    {p.compareAtPoisha ? ` · ${formatBdt(p.compareAtPoisha)}` : ""} · {t.stock}: {p.stock}
                  </p>
                  <p className="mt-1 text-sm text-text-main">
                    {s.approval[p.approval] ?? p.approval}
                    {p.published ? ` · ${t.published}` : ""}
                    {p.catalogUrl ? (
                      <> · <a href={p.catalogUrl} className="font-semibold text-brand-600 underline dark:text-brand-400">{t.viewCatalog}</a></>
                    ) : null}
                  </p>
                  {p.rejectionReason ? (
                    <p className="mt-1 text-sm text-red-700 dark:text-red-300">{t.reason}: {p.rejectionReason}</p>
                  ) : null}
                </div>
                {canWrite ? (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={ghostBtn} disabled={busy} onClick={() => startEdit(p)}>{t.edit}</button>
                    {(p.approval === "REJECTED" || p.approval === "CHANGES_REQUESTED") ? (
                      <button type="button" className={ghostBtn} disabled={busy}
                        onClick={() => void act(`/api/v1/public/vendor/products/${p.id}/resubmit`, "POST")}>
                        {t.resubmit}
                      </button>
                    ) : null}
                    {p.approval !== "APPROVED" ? (
                      <button type="button" className={ghostBtn} disabled={busy}
                        onClick={() => { if (window.confirm(t.confirmDelete)) void act(`/api/v1/public/vendor/products/${p.id}`, "DELETE"); }}>
                        {t.del}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canWrite && !showForm ? (
          <button type="button" className={`${primaryBtn} mt-4`} onClick={startCreate}>{t.newProduct}</button>
        ) : null}
      </section>

      {canWrite && showForm ? (
        <form onSubmit={onSubmit} className={`${cardClass} space-y-4`}>
          <h2 className="font-display text-lg font-bold text-text-main">
            {editing ? t.editProduct : t.newProduct}
          </h2>
          {editing?.approval === "APPROVED" ? (
            <p role="status" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">{t.approvedWarn}</p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelClass}>{t.nameBn}
              <input className={inputClass} value={form.nameBn} required maxLength={160}
                onChange={(e) => setForm({ ...form, nameBn: e.target.value })} />
            </label>
            <label className={labelClass}>{t.nameEn}
              <input className={inputClass} value={form.nameEn} required maxLength={160}
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })} />
            </label>
            <label className={labelClass}>{t.descBn}
              <textarea className={inputClass} rows={3} value={form.descriptionBn}
                onChange={(e) => setForm({ ...form, descriptionBn: e.target.value })} />
            </label>
            <label className={labelClass}>{t.descEn}
              <textarea className={inputClass} rows={3} value={form.descriptionEn}
                onChange={(e) => setForm({ ...form, descriptionEn: e.target.value })} />
            </label>
            <label className={labelClass}>{t.category}
              <select className={inputClass} value={form.categoryId}
                onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                <option value="">{t.noCategory}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{locale === "en" ? c.nameEn : c.nameBn}</option>
                ))}
              </select>
            </label>
            <label className={labelClass}>{t.brand}
              <select className={inputClass} value={form.brand}
                onChange={(e) => setForm({ ...form, brand: e.target.value })}>
                <option value="">{t.noBrand}</option>
                {brands.map((b) => (
                  <option key={b.slug} value={b.name}>{b.name}</option>
                ))}
                {/* Current brand not in the fetched list yet (still
                    loading, or since deleted): keep it selectable so
                    editing never silently drops it. */}
                {form.brand && form.brand !== NEW_BRAND
                  && !brands.some((b) => b.name === form.brand) ? (
                  <option value={form.brand}>{form.brand}</option>
                ) : null}
                <option value={NEW_BRAND}>{t.newBrand}</option>
              </select>
            </label>
            {form.brand === NEW_BRAND ? (
              <label className={labelClass}>{t.newBrandName}
                <input className={inputClass} value={form.newBrand} required maxLength={128}
                  onChange={(e) => setForm({ ...form, newBrand: e.target.value })} />
              </label>
            ) : null}
            <label className={labelClass}>{t.sku}
              <input className={inputClass} value={form.sku} required maxLength={64}
                onChange={(e) => setForm({ ...form, sku: e.target.value })} />
            </label>
            <label className={labelClass}>{t.price}
              <input className={inputClass} value={form.price} required inputMode="decimal" placeholder="1250"
                onChange={(e) => setForm({ ...form, price: e.target.value })} />
            </label>
            <label className={labelClass}>{t.compareAt}
              <input className={inputClass} value={form.compareAt} inputMode="decimal"
                onChange={(e) => setForm({ ...form, compareAt: e.target.value })} />
            </label>
            <label className={labelClass}>{t.stock}
              <input className={inputClass} value={form.stock} inputMode="numeric" type="number" min={0}
                onChange={(e) => setForm({ ...form, stock: e.target.value })} />
            </label>
            <label className={labelClass}>{t.weight}
              <input className={inputClass} value={form.weight} inputMode="numeric" type="number" min={1}
                onChange={(e) => setForm({ ...form, weight: e.target.value })} />
            </label>
          </div>

          <div>
            <p className={labelClass}>{t.images}</p>
            {form.imageUrls.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-3">
                {form.imageUrls.map((url) => (
                  <li key={url} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url} alt="" className="h-20 w-20 rounded-2xl border border-border object-cover" />
                    <button type="button" aria-label={`${t.remove} ${url}`}
                      className="absolute -right-2 -top-2 flex h-11 w-11 items-center justify-center rounded-full bg-card text-sm font-bold text-red-700 shadow dark:text-red-300"
                      onClick={() => setForm((f) => ({ ...f, imageUrls: f.imageUrls.filter((u) => u !== url) }))}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className={`${ghostBtn} mt-3 cursor-pointer`}>
              {busy ? t.uploading : t.uploadImage}
              <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="sr-only"
                onChange={(e) => { void onUpload(e.target.files?.[0] ?? null); e.target.value = ""; }} />
            </label>
            {library.length > 0 ? (
              <div className="mt-3">
                <p className="text-sm text-text-muted">{t.library}</p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {library.map((asset) => (
                    <li key={asset.id}>
                      <button type="button" title={asset.filename}
                        className="block min-h-[44px] min-w-[44px] rounded-2xl focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                        onClick={() => setForm((f) => ({
                          ...f,
                          imageUrls: f.imageUrls.includes(asset.url) ? f.imageUrls : [...f.imageUrls, asset.url].slice(0, 10),
                        }))}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={asset.url} alt={asset.filename} className="h-14 w-14 rounded-2xl border border-border object-cover" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="mt-3 flex gap-2">
              <input className={inputClass} value={urlInput} placeholder={t.imageUrl} aria-label={t.imageUrl}
                onChange={(e) => setUrlInput(e.target.value)} />
              <button type="button" className={`${ghostBtn} mt-1 shrink-0`}
                onClick={() => {
                  const url = urlInput.trim();
                  if (url) setForm((f) => ({ ...f, imageUrls: [...f.imageUrls, url].slice(0, 10) }));
                  setUrlInput("");
                }}>
                {t.add}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryBtn} disabled={busy}>
              {busy ? t.busy : editing
                ? (editing.approval === "REJECTED" || editing.approval === "CHANGES_REQUESTED" ? t.saveResubmit : t.save)
                : t.submit}
            </button>
            <button type="button" className={ghostBtn} disabled={busy}
              onClick={() => { setShowForm(false); setEditing(null); }}>
              {t.cancel}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
