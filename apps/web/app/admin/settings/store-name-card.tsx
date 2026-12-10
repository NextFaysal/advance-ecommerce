"use client";

// Business Identity card — Settings index (identity core slice).
// Allows merchants to dynamically configure the store's public
// identity, resolved server-side by src/identity/business-identity.ts
// and served to the storefront through GET /api/v1/public/settings:
//  1. Store Name (`general.store_name`)
//  2. Tagline (`general.tagline`) — header/footer + SEO fallback
//  3. Logo URL (`branding.logo_url`) with live image preview
//  4. Favicon URL (`branding.favicon_url`) — root layout metadata
//  5. Support Phone (`general.support_phone`)
//  6. WhatsApp Number (`general.whatsapp_number`) — floating button
//     + footer; falls back to the support phone when empty
//  7. Support Email (`general.support_email`)
//  8. Store Address (`general.store_address`)
//  9. BIN (`general.store_bin`) — NON-PUBLIC: admin + invoices only,
//     saved with isPublic=false and never served publicly
// 10. Trade Licence (`general.trade_licence`) — footer + JSON-LD
// 11. Social profile URLs (`social.facebook_url` / `instagram_url` /
//     `youtube_url` / `tiktok_url`) — footer/header + JSON-LD sameAs
//
// Saves changed fields only, through POST /api/v1/admin/settings
// { key, value, reason, isPublic } with audit logging. An empty
// audit reason automatically defaults to "Store profile and
// branding update" to ensure seamless saves. Empty values are
// allowed everywhere (empty = not configured, consumers hide the
// field); a non-empty social URL must be http/https (a bare domain
// like facebook.com/shop is normalized to https://…).

import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { MediaFieldButton } from "@/media/MediaFieldButton";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import type { SocialLinks } from "@/identity/types";
import { SETTINGS_STRINGS } from "./strings";

interface StoreNameCardProps {
  /** Effective store name (initial value) */
  initial?: string;
  initialName?: string;
  initialTagline?: string;
  initialLogoUrl?: string;
  initialFaviconUrl?: string;
  initialSupportPhone?: string;
  initialWhatsappNumber?: string;
  initialSupportEmail?: string;
  initialStoreAddress?: string;
  /** Non-public BIN — initial value loaded server-side only. */
  initialStoreBin?: string;
  initialTradeLicence?: string;
  initialSocialLinks?: SocialLinks;
  dbReady: boolean;
}

type FieldKind = "text" | "imageUrl" | "socialUrl" | "phone" | "email";

interface IdentityForm {
  storeName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
  supportPhone: string;
  whatsappNumber: string;
  supportEmail: string;
  storeAddress: string;
  storeBin: string;
  tradeLicence: string;
  facebookUrl: string;
  instagramUrl: string;
  youtubeUrl: string;
  tiktokUrl: string;
}

interface FieldDef {
  formKey: keyof IdentityForm;
  settingKey: string;
  isPublic: boolean;
  kind: FieldKind;
  labelBn: string;
  labelEn: string;
}

const FIELD_DEFS: FieldDef[] = [
  { formKey: "storeName", settingKey: "general.store_name", isPublic: true, kind: "text", labelBn: "স্টোরের নাম", labelEn: "Store Name" },
  { formKey: "tagline", settingKey: "general.tagline", isPublic: true, kind: "text", labelBn: "ট্যাগলাইন", labelEn: "Tagline" },
  { formKey: "logoUrl", settingKey: "branding.logo_url", isPublic: true, kind: "imageUrl", labelBn: "লোগো URL", labelEn: "Logo URL" },
  { formKey: "faviconUrl", settingKey: "branding.favicon_url", isPublic: true, kind: "imageUrl", labelBn: "ফেভিকন URL", labelEn: "Favicon URL" },
  { formKey: "supportPhone", settingKey: "general.support_phone", isPublic: true, kind: "phone", labelBn: "সাপোর্ট ফোন", labelEn: "Support Phone" },
  { formKey: "whatsappNumber", settingKey: "general.whatsapp_number", isPublic: true, kind: "phone", labelBn: "হোয়াটসঅ্যাপ নম্বর", labelEn: "WhatsApp Number" },
  { formKey: "supportEmail", settingKey: "general.support_email", isPublic: true, kind: "email", labelBn: "সাপোর্ট ইমেইল", labelEn: "Support Email" },
  { formKey: "storeAddress", settingKey: "general.store_address", isPublic: true, kind: "text", labelBn: "স্টোরের ঠিকানা", labelEn: "Store Address" },
  // BIN stays non-public: invoices/admin only, never the storefront.
  { formKey: "storeBin", settingKey: "general.store_bin", isPublic: false, kind: "text", labelBn: "BIN নম্বর", labelEn: "BIN Number" },
  { formKey: "tradeLicence", settingKey: "general.trade_licence", isPublic: true, kind: "text", labelBn: "ট্রেড লাইসেন্স নম্বর", labelEn: "Trade Licence Number" },
  { formKey: "facebookUrl", settingKey: "social.facebook_url", isPublic: true, kind: "socialUrl", labelBn: "ফেসবুক URL", labelEn: "Facebook URL" },
  { formKey: "instagramUrl", settingKey: "social.instagram_url", isPublic: true, kind: "socialUrl", labelBn: "ইনস্টাগ্রাম URL", labelEn: "Instagram URL" },
  { formKey: "youtubeUrl", settingKey: "social.youtube_url", isPublic: true, kind: "socialUrl", labelBn: "ইউটিউব URL", labelEn: "YouTube URL" },
  { formKey: "tiktokUrl", settingKey: "social.tiktok_url", isPublic: true, kind: "socialUrl", labelBn: "টিকটক URL", labelEn: "TikTok URL" },
];

/**
 * Normalize + validate one field value. Returns the value to save,
 * or null when invalid. Empty is always valid (= not configured).
 */
function normalizeField(kind: FieldKind, raw: string): string | null {
  const value = raw.trim();
  if (value === "") return "";
  if (kind === "socialUrl") {
    // Bare domain/path (facebook.com/shop) gains https://; anything
    // else must already be an http/https URL.
    const candidate = /^https?:\/\//i.test(value)
      ? value
      : /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(value)
        ? `https://${value}`
        : value;
    try {
      const url = new URL(candidate);
      return url.protocol === "http:" || url.protocol === "https:" ? candidate : null;
    } catch {
      return null;
    }
  }
  if (kind === "imageUrl") {
    // Media-library URLs may be site-relative; absolute ones must be
    // http/https (no data:/javascript: etc. in a public setting).
    if (value.startsWith("/")) return value;
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:" ? value : null;
    } catch {
      return null;
    }
  }
  if (kind === "email") {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
  }
  if (kind === "phone") {
    return /^[+0-9][0-9\s-]*$/.test(value) && value.replace(/\D/g, "").length >= 6
      ? value
      : null;
  }
  return value;
}

const INPUT_CLASS =
  "mt-1 block min-h-[44px] w-full rounded-lg border border-border bg-card px-3 text-sm text-text-main shadow-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100 dark:focus:ring-brand-900";
const LABEL_CLASS = "text-xs font-semibold uppercase tracking-wider text-text-muted";

export function StoreNameCard({
  initial = "",
  initialName = "",
  initialTagline = "",
  initialLogoUrl = "",
  initialFaviconUrl = "",
  initialSupportPhone = "",
  initialWhatsappNumber = "",
  initialSupportEmail = "",
  initialStoreAddress = "",
  initialStoreBin = "",
  initialTradeLicence = "",
  initialSocialLinks,
  dbReady,
}: StoreNameCardProps) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const isBn = locale === "bn";

  const initialForm: IdentityForm = {
    storeName: initialName || initial,
    tagline: initialTagline,
    logoUrl: initialLogoUrl,
    faviconUrl: initialFaviconUrl,
    supportPhone: initialSupportPhone,
    whatsappNumber: initialWhatsappNumber,
    supportEmail: initialSupportEmail,
    storeAddress: initialStoreAddress,
    storeBin: initialStoreBin,
    tradeLicence: initialTradeLicence,
    facebookUrl: initialSocialLinks?.facebook ?? "",
    instagramUrl: initialSocialLinks?.instagram ?? "",
    youtubeUrl: initialSocialLinks?.youtube ?? "",
    tiktokUrl: initialSocialLinks?.tiktok ?? "",
  };

  const [form, setForm] = useState<IdentityForm>(initialForm);
  const [saved, setSaved] = useState<IdentityForm>(initialForm);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);
  const [saving, setSaving] = useState(false);

  function setField(formKey: keyof IdentityForm, value: string) {
    setForm((prev) => ({ ...prev, [formKey]: value }));
  }

  async function handleSave() {
    setStatus("");
    const auditReason =
      reason.trim() || (isBn ? "স্টোর প্রোফাইল ও ব্র্যান্ডিং আপডেট" : "Store profile and branding update");

    // Normalize + validate every field first; an invalid value
    // blocks the whole save and names the offending fields.
    const normalized = { ...form };
    const invalid: string[] = [];
    for (const def of FIELD_DEFS) {
      const value = normalizeField(def.kind, form[def.formKey]);
      if (value === null) {
        invalid.push(isBn ? def.labelBn : def.labelEn);
      } else {
        normalized[def.formKey] = value;
      }
    }
    if (invalid.length > 0) {
      setStatusOk(false);
      setStatus(
        isBn
          ? `${invalid.join(", ")} সঠিক নয় — সোশ্যাল URL অবশ্যই http/https হতে হবে, বাকি ফিল্ড খালি রাখা যাবে।`
          : `${invalid.join(", ")} is not valid — social URLs must be http/https; fields may be left empty.`,
      );
      return;
    }
    // Show the normalized values (e.g. https:// added) as saved.
    setForm(normalized);

    const changed = FIELD_DEFS.filter(
      (def) => normalized[def.formKey] !== saved[def.formKey].trim(),
    );
    if (changed.length === 0) {
      setStatusOk(true);
      setStatus(isBn ? "কোনো পরিবর্তন করা হয়নি।" : "No changes were made.");
      return;
    }

    setSaving(true);
    try {
      const results = await Promise.all(
        changed.map(async (def) => {
          const res = await fetch("/api/v1/admin/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              key: def.settingKey,
              value: normalized[def.formKey],
              reason: auditReason,
              isPublic: def.isPublic,
            }),
          });
          return { def, ok: res.ok };
        }),
      );

      const failed = results.filter((r) => !r.ok);
      // Fields that did save stay saved — reflect them so a retry
      // only re-sends what actually failed.
      setSaved((prev) => {
        const next = { ...prev };
        for (const r of results) {
          if (r.ok) next[r.def.formKey] = normalized[r.def.formKey];
        }
        return next;
      });
      if (failed.length > 0) {
        setStatusOk(false);
        setStatus(
          isBn
            ? `${failed.map((f) => f.def.labelBn).join(", ")} সেভ করা যায়নি।`
            : `Failed to save ${failed.map((f) => f.def.labelEn).join(", ")}.`,
        );
      } else {
        setStatusOk(true);
        setStatus(
          isBn
            ? "স্টোর ব্র্যান্ডিং ও প্রোফাইল সফলভাবে সংরক্ষিত হয়েছে!"
            : "Store branding and profile updated successfully!",
        );
      }
    } catch {
      setStatusOk(false);
      setStatus(isBn ? "সার্ভারের সঙ্গে যোগাযোগ করা যায়নি।" : "Network error, could not reach server.");
    } finally {
      setSaving(false);
    }
  }

  function textField(
    formKey: keyof IdentityForm,
    label: string,
    opts: {
      type?: string;
      placeholder?: string;
      maxLength?: number;
      hint?: string;
      span2?: boolean;
      autoComplete?: string;
    } = {},
  ) {
    return (
      <div className={opts.span2 ? "sm:col-span-2" : undefined}>
        <label className="block">
          <span className={LABEL_CLASS}>{label}</span>
          <input
            type={opts.type ?? "text"}
            placeholder={opts.placeholder}
            maxLength={opts.maxLength}
            autoComplete={opts.autoComplete}
            value={form[formKey]}
            onChange={(e) => setField(formKey, e.target.value)}
            disabled={saving}
            className={INPUT_CLASS}
          />
        </label>
        {opts.hint ? <p className="mt-1 text-[11px] text-text-muted">{opts.hint}</p> : null}
      </div>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-brand-600 h-1.5 w-full" aria-hidden="true" />
      <div className="p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="bg-brand-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-brand-ink shadow-md">
            <Icon name="store" size={20} />
          </span>
          <div>
            <h2 className="font-display text-base font-semibold text-text-main">
              {isBn ? "স্টোর ব্র্যান্ডিং ও প্রোফাইল" : "Store Branding & Profile"}
            </h2>
            <p className="text-xs text-text-muted">
              {isBn
                ? "ওয়েবসাইট হেডার, ফুটার, চালান এবং ইনভয়েসের নাম, লোগো ও যোগাযোগ তথ্য পরিবর্তন করুন।"
                : "Manage website header, footer, invoices, and customer contact information dynamically."}
            </p>
          </div>
        </div>

        {!dbReady && (
          <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300">
            {s.snDbWarning}
          </p>
        )}

        {/* Inputs Grid */}
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {textField("storeName", isBn ? "স্টোরের নাম (Store Name)" : "Store Name", {
            placeholder: isBn ? "যেমন: Advance Ecommerce" : "e.g. Advance Ecommerce",
            maxLength: 120,
            span2: true,
          })}

          {textField("tagline", isBn ? "ট্যাগলাইন (Tagline)" : "Tagline", {
            placeholder: isBn ? "যেমন: সারাদেশে হোম ডেলিভারি" : "e.g. Home delivery across Bangladesh",
            maxLength: 160,
            span2: true,
            hint: isBn
              ? "হেডার/ফুটারে দেখাবে এবং SEO বিবরণ না থাকলে সেটাই ব্যবহৃত হবে।"
              : "Shown in header/footer and used as the SEO description when none is set.",
          })}

          {/* Logo URL */}
          <div>
            <label className="block">
              <span className={LABEL_CLASS}>
                {isBn ? "স্টোর লোগো URL (Logo Image URL)" : "Store Logo URL"}
              </span>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="url"
                  placeholder="https://example.com/logo.png"
                  value={form.logoUrl}
                  onChange={(e) => setField("logoUrl", e.target.value)}
                  disabled={saving}
                  className={`${INPUT_CLASS} mt-0 flex-1`}
                />
                {form.logoUrl ? (
                  <div className="flex min-h-[44px] w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface p-1">
                    <img
                      src={form.logoUrl}
                      alt="Logo preview"
                      className="max-h-full max-w-full object-contain"
                      onError={(e) => {
                        (e.currentTarget as HTMLElement).style.display = "none";
                      }}
                    />
                  </div>
                ) : null}
              </div>
            </label>
            <div className="mt-2">
              <MediaFieldButton
                className="min-h-[44px]"
                onSelect={(url) => setField("logoUrl", url)}
                disabled={saving}
              />
            </div>
            <p className="mt-1 text-[11px] text-text-muted">
              {isBn ? "হেডার এবং ফুটারে টেক্সটের বদলে লোগো ছবি দেখাবে।" : "Replaces default text brand with logo in header & footer."}
            </p>
          </div>

          {/* Favicon URL */}
          <div>
            <label className="block">
              <span className={LABEL_CLASS}>
                {isBn ? "ফেভিকন URL (Favicon / Icon URL)" : "Favicon URL"}
              </span>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="url"
                  placeholder="https://example.com/favicon.ico"
                  value={form.faviconUrl}
                  onChange={(e) => setField("faviconUrl", e.target.value)}
                  disabled={saving}
                  className={`${INPUT_CLASS} mt-0 flex-1`}
                />
                {form.faviconUrl ? (
                  <div className="flex min-h-[44px] w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface p-1">
                    <img
                      src={form.faviconUrl}
                      alt="Favicon preview"
                      className="h-6 w-6 object-contain"
                      onError={(e) => {
                        (e.currentTarget as HTMLElement).style.display = "none";
                      }}
                    />
                  </div>
                ) : null}
              </div>
            </label>
            <div className="mt-2">
              <MediaFieldButton
                className="min-h-[44px]"
                onSelect={(url) => setField("faviconUrl", url)}
                disabled={saving}
              />
            </div>
            <p className="mt-1 text-[11px] text-text-muted">
              {isBn ? "ব্রাউজার ট্যাবে প্রদর্শিত ছোট আইকন।" : "Icon displayed in browser tabs."}{" "}
              {isBn
                ? "লাইব্রেরি থেকে বাছলে ছবির (PNG) URL বসবে — .ico/.svg ফেভিকনের জন্য URL পেস্ট করুন।"
                : "Picking from the library inserts an image (PNG) URL — paste the URL for .ico/.svg favicons."}
            </p>
          </div>

          {textField("supportPhone", isBn ? "সাপোর্ট ফোন নম্বর (Support Phone)" : "Support Phone", {
            type: "tel",
            placeholder: "+8801700000000",
            autoComplete: "tel",
          })}

          {textField("whatsappNumber", isBn ? "হোয়াটসঅ্যাপ নম্বর (WhatsApp Number)" : "WhatsApp Number", {
            type: "tel",
            placeholder: "+8801700000000",
            autoComplete: "tel",
            hint: isBn
              ? "ভাসমান হোয়াটসঅ্যাপ বোতাম ও ফুটারে ব্যবহৃত হবে। খালি থাকলে সাপোর্ট ফোনই ব্যবহৃত হবে।"
              : "Used by the floating WhatsApp button and footer. Empty falls back to the support phone.",
          })}

          {textField("supportEmail", isBn ? "সাপোর্ট ইমেইল (Support Email)" : "Support Email", {
            type: "email",
            placeholder: "support@example.com",
            autoComplete: "email",
          })}

          {textField("storeAddress", isBn ? "স্টোরের ঠিকানা (Store Address)" : "Store Address", {
            placeholder: isBn ? "যেমন: ধানমন্ডি, ঢাকা-১২০৯" : "e.g. Dhanmondi, Dhaka-1209",
          })}

          {textField("storeBin", isBn ? "BIN নম্বর (BIN Number)" : "BIN Number", {
            placeholder: isBn ? "যেমন: ০০০০০০০০০-০০০০" : "e.g. 000000000-0000",
            hint: isBn
              ? "শুধু ইনভয়েস ও অ্যাডমিনে ব্যবহৃত হয় — ওয়েবসাইটে প্রকাশিত হয় না।"
              : "Used on invoices and in admin only — never published on the website.",
          })}

          {textField(
            "tradeLicence",
            isBn ? "ট্রেড লাইসেন্স নম্বর (Trade Licence Number)" : "Trade Licence Number",
            {
              placeholder: isBn ? "যেমন: TRAD/DNCC/000000/2026" : "e.g. TRAD/DNCC/000000/2026",
              hint: isBn
                ? "ফুটারে প্রকাশিত হবে।"
                : "Published in the website footer.",
            },
          )}

          {/* Social profile URLs */}
          <div className="sm:col-span-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              {isBn ? "সোশ্যাল মিডিয়া লিংক (Social Links)" : "Social Links"}
            </h3>
            <p className="mt-1 text-[11px] text-text-muted">
              {isBn
                ? "ফুটার/হেডারে দেখাবে। খালি থাকলে সেই নেটওয়ার্ক দেখাবে না।"
                : "Shown in the footer/header. Leave empty to hide that network."}
            </p>
          </div>

          {textField("facebookUrl", isBn ? "ফেসবুক URL (Facebook URL)" : "Facebook URL", {
            type: "url",
            placeholder: "https://www.facebook.com/yourshop",
          })}
          {textField("instagramUrl", isBn ? "ইনস্টাগ্রাম URL (Instagram URL)" : "Instagram URL", {
            type: "url",
            placeholder: "https://www.instagram.com/yourshop",
          })}
          {textField("youtubeUrl", isBn ? "ইউটিউব URL (YouTube URL)" : "YouTube URL", {
            type: "url",
            placeholder: "https://www.youtube.com/@yourshop",
          })}
          {textField("tiktokUrl", isBn ? "টিকটক URL (TikTok URL)" : "TikTok URL", {
            type: "url",
            placeholder: "https://www.tiktok.com/@yourshop",
          })}

          {/* Audit Reason (Optional) */}
          <div className="sm:col-span-2">
            <label className="block">
              <span className={LABEL_CLASS}>
                {isBn ? "অডিট নোট / পরিবর্তনের কারণ (ঐচ্ছিক)" : "Audit Reason (Optional)"}
              </span>
              <input
                type="text"
                placeholder={isBn ? "যেমন: স্টোর ব্র্যান্ডিং তথ্য পরিবর্তন" : "e.g. Store profile update"}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={saving}
                className={INPUT_CLASS}
              />
            </label>
          </div>
        </div>

        {/* Action Button */}
        <div className="mt-5 flex items-center justify-end gap-3 border-t border-border pt-4">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="brand-gradient inline-flex min-h-[44px] items-center justify-center rounded-lg px-6 text-sm font-semibold text-white shadow-md transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? (isBn ? "সংরক্ষণ হচ্ছে..." : "Saving...") : (isBn ? "পরিবর্তন সংরক্ষণ করুন" : "Save Changes")}
          </button>
        </div>

        {status && (
          <div
            role="status"
            className={`mt-4 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
              statusOk
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                statusOk
                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-200"
                  : "bg-rose-100 text-rose-700 dark:bg-rose-900 dark:text-rose-200"
              }`}
            >
              <Icon name={statusOk ? "check" : "alert"} size={14} />
            </span>
            <p className="leading-relaxed font-medium">{status}</p>
          </div>
        )}
      </div>
    </section>
  );
}
