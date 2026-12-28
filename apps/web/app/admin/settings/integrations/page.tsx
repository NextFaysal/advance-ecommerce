"use client";

/**
 * Admin > Settings > Integrations Management
 *
 * Full interactive configuration for Cloudflare R2, Meilisearch, AI Provider,
 * and Redis, with direct links to Payments, Shipping, Notifications, and Tracking.
 * Secrets are saved encrypted (AES-256-GCM) via POST /api/v1/admin/settings.
 * UI copy: doc-30 dictionary (../strings-b); card titles/descriptions are
 * stored as dictionary keys so the whole page renders in ONE locale.
 *
 * R2 card (wave H1): real Test connection — the server resolves the
 * SAVED config (with failure reason) and mints presigned URLs for a
 * tiny test object; THIS browser then PUTs/GETs it exactly like a
 * media upload, so bucket CORS — the usual silent killer — is
 * actually exercised and reported per step. The card also carries
 * the ready-to-paste CORS policy and a Public-CDN-empty warning.
 *
 * Meta (F-commerce) cards — W1 slice B (inbox audit 2026-12-11): the old
 * "Test" button was fake (setTimeout + always ok) on EVERY card. Now only
 * Meta cards have a Test button and it calls the real validation endpoint
 * POST /api/v1/admin/integrations/meta-test (saved credentials checked
 * against Graph; core = presence only, labelled as such). Non-Meta cards
 * have no test endpoint, so they no longer pretend to have one. Meta copy
 * (descriptions, setup guides, webhook URL panel) lives in
 * ./meta-setup-content, bn+en, rendered in ONE locale. Test results are
 * shown inline with their timestamp only — no invented persistence.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { SETTINGS_B_STRINGS, type SettingsBStrings } from "../strings-b";
import {
  META_CARD_DESCRIPTIONS,
  META_SETUP_GUIDES,
  META_SETUP_STRINGS,
  type Bilingual,
  type MetaChannelId,
} from "./meta-setup-content";

type SKey = keyof SettingsBStrings;

interface FieldDef {
  key: string;
  label: string;
  labelKey?: SKey;
  placeholder: string;
  placeholderKey?: SKey;
  secret?: boolean;
  defaultValue?: string;
  /** Bilingual hint rendered under the field (Meta verify token). */
  hint?: Bilingual;
}
interface IntegrationCardDef {
  id: string;
  titleKey: SKey;
  titleEnText: string;
  /** strings-b description key (non-Meta cards). Meta cards use
   *  META_CARD_DESCRIPTIONS via metaChannel instead — they previously
   *  reused the Redis description by mistake. */
  descKey?: SKey;
  /** Set on Meta cards: enables the real Test button, setup guide,
   *  and (core) the webhook callback URL panel. */
  metaChannel?: MetaChannelId;
  category: string;
  fields: FieldDef[];
  /** Save even an empty value (the key's resolver treats "" as
   *  "not configured" and falls back). Redis only: clearing the URL
   *  must hand control back to the env REDIS_URL fallback. */
  allowEmptySave?: boolean;
}

const INTEGRATIONS: IntegrationCardDef[] = [
  {
    id: "r2",
    titleKey: "intTitle",
    titleEnText: "Cloudflare R2 Storage (S3-Compatible)",
    descKey: "intR2Desc",
    category: "storage",
    fields: [
      { key: "storage.r2.endpoint", label: "R2 Endpoint URL", placeholder: "https://<account_id>.r2.cloudflarestorage.com" },
      { key: "storage.r2.bucket", label: "Bucket Name", placeholder: "my-store-assets" },
      { key: "storage.r2.access_key_id", label: "Access Key ID", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
      { key: "storage.r2.secret_access_key", label: "Secret Access Key", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
      { key: "storage.cdn_url", label: "Public CDN URL", placeholder: "https://assets.yourstore.com" },
    ],
  },
  {
    id: "meilisearch",
    titleKey: "intTitle",
    titleEnText: "Meilisearch Fast Search Engine",
    descKey: "intMeiliDesc",
    category: "search",
    fields: [
      { key: "general.meilisearch.host", label: "Meilisearch Host", placeholder: "http://127.0.0.1:7700 or https://search.yourdomain.com" },
      { key: "general.meilisearch.api_key", label: "Master / Search API Key", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
    ],
  },
  {
    id: "ai",
    titleKey: "intTitle",
    titleEnText: "AI Copywriter & Classification Engine",
    descKey: "intAiDesc",
    category: "ai",
    fields: [
      { key: "general.ai.model", label: "Model Name", placeholder: "gpt-4o-mini", defaultValue: "gpt-4o-mini" },
      { key: "general.ai.api_key", label: "API Key", placeholder: "sk-...", secret: true },
      { key: "general.ai.base_url", label: "Base URL", labelKey: "intBaseUrlOptional", placeholder: "https://api.openai.com/v1" },
    ],
  },
  {
    id: "upay",
    titleKey: "intTitle",
    titleEnText: "Upay Payment Gateway",
    descKey: "intUpayDesc",
    category: "payment",
    fields: [
      { key: "payment.upay.merchant_id", label: "Merchant ID", placeholder: "Upay-issued merchant id" },
      { key: "payment.upay.merchant_key", label: "Merchant Key", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
      { key: "payment.upay.merchant_code", label: "Merchant Code", placeholder: "Upay-issued merchant code" },
      { key: "payment.upay.merchant_category_code", label: "Merchant Category Code", labelKey: "intCatCodeOptional", placeholder: "e.g. 5411" },
      { key: "payment.upay.api_base_url", label: "API Base URL Override", labelKey: "intApiBaseOptional", placeholder: "Only when Upay's document says otherwise" },
    ],
  },
  {
    id: "rocket",
    titleKey: "intTitle",
    titleEnText: "Rocket Manual Payment",
    descKey: "intRocketDesc",
    category: "payment",
    fields: [
      { key: "payment.rocket.merchant_number", label: "Merchant Rocket Number", placeholder: "01XXXXXXXXX" },
      { key: "payment.rocket.account_name", label: "Account Holder Name", labelKey: "intAccountNameOptional", placeholder: "", placeholderKey: "intAccountNamePlaceholder" },
    ],
  },
  {
    id: "redis",
    titleKey: "intTitle",
    titleEnText: "Redis Cache & Live Event Bus",
    descKey: "intRedisUrlDesc",
    category: "redis",
    allowEmptySave: true,
    fields: [
      // secret: the URL embeds the Redis password. It is stored
      // AES-256-GCM encrypted (settings.ts EXACT_SECRET_KEYS) and
      // never returned by the settings API, so this field always
      // loads empty — saving writes the override that
      // src/lib/redis-config.ts resolves at boot (env = fallback).
      { key: "general.redis.url", label: "Redis Connection URL", placeholder: "redis://127.0.0.1:6379 or rediss://default:token@...", secret: true },
    ],
  },
  {
    id: "meta_core",
    titleKey: "intTitle",
    titleEnText: "Meta App & Webhook (F-Commerce Core)",
    metaChannel: "core",
    category: "meta",
    fields: [
      { key: "meta.app_id", label: "Meta App ID", placeholder: "e.g. 123456789012345" },
      { key: "meta.app_secret", label: "Meta App Secret", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
      { key: "meta.webhook_verify_token", label: "Webhook Verify Token", placeholder: "Custom secret token for webhook handshake", secret: true, hint: META_SETUP_STRINGS.verifyTokenHint },
    ],
  },
  {
    id: "meta_messenger",
    titleKey: "intTitle",
    titleEnText: "Facebook Messenger (Page Messaging)",
    metaChannel: "messenger",
    category: "meta",
    fields: [
      { key: "meta.page_id", label: "Facebook Page ID", placeholder: "e.g. 109876543210987" },
      { key: "meta.page_access_token", label: "Page Access Token (Permanent / Long-lived)", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
    ],
  },
  {
    id: "meta_whatsapp",
    titleKey: "intTitle",
    titleEnText: "WhatsApp Cloud API",
    metaChannel: "whatsapp",
    category: "meta",
    fields: [
      { key: "meta.whatsapp_phone_number_id", label: "WhatsApp Phone Number ID", placeholder: "e.g. 105948372615243" },
      { key: "meta.waba_id", label: "WhatsApp Business Account ID (WABA ID)", placeholder: "e.g. 192837465019283" },
      { key: "meta.whatsapp_access_token", label: "WhatsApp System User Access Token", placeholder: "", placeholderKey: "intWriteOnly", secret: true },
    ],
  },
  {
    id: "meta_instagram",
    titleKey: "intTitle",
    titleEnText: "Instagram Direct Messaging",
    metaChannel: "instagram",
    category: "meta",
    fields: [
      { key: "meta.ig_id", label: "Instagram Account ID (IG ID)", placeholder: "e.g. 17841400000000000" },
    ],
  },
];

// Card titles in Bangla (the English titles are titleEnText above).
const TITLES_BN: Record<string, string> = {
  r2: "ক্লাউডফ্লেয়ার R2 স্টোরেজ (S3-সামঞ্জস্যপূর্ণ)",
  meilisearch: "মেইলিসার্চ দ্রুত সার্চ ইঞ্জিন",
  ai: "AI অ্যাসিস্ট প্রোভাইডার (OpenAI / LLM)",
  upay: "উপায় পেমেন্ট গেটওয়ে (Upay)",
  rocket: "রকেট ম্যানুয়াল পেমেন্ট (Rocket)",
  redis: "রেডিস ক্যাশ ও লাইভ পাব/সাব",
  meta_core: "মেটা অ্যাপ ও ওয়েবহুক (F-Commerce কোর)",
  meta_messenger: "ফেসবুক মেসেঞ্জার পেজ ইন্টিগ্রেশন (Messenger)",
  meta_whatsapp: "হোয়াটসঅ্যাপ ক্লাউড API (WhatsApp Cloud API)",
  meta_instagram: "ইনস্টাগ্রাম ডিরেক্ট মেসেজিং (Instagram Direct)",
};

const MODULE_LINKS: { titleBn: string; titleEn: string; descKey: SKey; href: string; badgeKey: SKey }[] = [
  { titleBn: "পেমেন্ট গেটওয়ে সেটিংস", titleEn: "Payment Gateways", descKey: "intModPaymentsDesc", href: "/admin/settings/payments", badgeKey: "intProviders10" },
  { titleBn: "কুরিয়ার ও লজিস্টিকস", titleEn: "Courier & Shipping", descKey: "intModShippingDesc", href: "/admin/settings/shipping", badgeKey: "intProviders5" },
  { titleBn: "SMS ও ইমেইল নোটিফিকেশন", titleEn: "SMS & Notifications", descKey: "intModNotifDesc", href: "/admin/settings/notifications", badgeKey: "intLiveGateway" },
  { titleBn: "মার্কেটিং ও পিক্সেল ট্র্যাকিং", titleEn: "Tracking & Pixels", descKey: "intModTrackingDesc", href: "/admin/settings/tracking", badgeKey: "intServerCapi" },
];

/** Mirrors MetaChannelHealthResult (src/inbox/channel-health.ts). */
interface MetaTestResult {
  ok: boolean;
  channel: MetaChannelId;
  verifiedByProvider: boolean;
  detail: Bilingual;
  checkedAt: string;
  identityName?: string;
  identityId?: string;
  missingFields?: string[];
}

/* Wave H1: R2 storage test copy (bn/en, one locale rendered). */
const STORAGE_STRINGS = {
  testSavedOnly: {
    bn: "টেস্ট সেভ করা সেটিং দিয়ে চলবে — আগে Save করুন, তারপর Test। ব্রাউজার থেকে সরাসরি bucket-এ ছোট্ট একটি test file পাঠিয়ে যাচাই করা হবে (আসল আপলোডের মতোই)।",
    en: "The test uses the SAVED settings — Save first, then Test. This browser sends a tiny test file straight to the bucket, exactly like a real upload.",
  },
  stepConfig: { bn: "সেটিং যাচাই (endpoint/bucket/key)", en: "Settings check (endpoint/bucket/keys)" },
  stepPut: { bn: "ব্রাউজার থেকে bucket-এ আপলোড (CORS সহ)", en: "Browser upload to bucket (incl. CORS)" },
  stepGet: { bn: "Bucket থেকে ফাইল পড়া (signed GET)", en: "Read back from bucket (signed GET)" },
  stepPublic: { bn: "Public URL দিয়ে ছবি দেখা যাবে কিনা", en: "Public URL serves the file" },
  stepCleanup: { bn: "Test file মুছে ফেলা", en: "Delete the test file" },
  corsBlocked: {
    bn: "ব্রাউজার bucket পর্যন্ত পৌঁছাতে পারেনি — প্রায় নিশ্চিতভাবে bucket-এর CORS policy-তে এই সাইটের origin allow নেই। নিচের CORS policy Cloudflare R2 > bucket > Settings > CORS-এ বসান।",
    en: "The browser could not reach the bucket — almost certainly the bucket CORS policy does not allow this site's origin. Paste the CORS policy below into Cloudflare R2 > bucket > Settings > CORS.",
  },
  httpFail: {
    bn: "Bucket উত্তর দিয়েছে কিন্তু reject করেছে",
    en: "The bucket answered but rejected the request",
  },
  publicFail: {
    bn: "Public URL থেকে file পাওয়া যায়নি — Public CDN URL ঠিক আছে কিনা ও bucket-এর public access/custom domain চালু আছে কিনা দেখুন। আপলোড হলেও ছবি ভাঙা দেখাবে।",
    en: "The file is not reachable at the Public URL — check the Public CDN URL and that bucket public access / custom domain is on. Uploads would succeed but images would show broken.",
  },
  cleanupFail: {
    bn: "Test file মোছা যায়নি (CORS-এ DELETE allow নাও থাকতে পারে) — bucket-এ media/.storage-test/ থেকে নিজে মুছে ফেলতে পারেন, ক্ষতি নেই।",
    en: "Could not delete the test file (DELETE may not be allowed in CORS) — you can remove media/.storage-test/ from the bucket manually; harmless.",
  },
  cdnEmptyWarn: {
    bn: "Public CDN URL খালি — আপলোড হলেও ছবির public link কাজ করবে না, ছবি ভাঙা দেখাবে। r2.dev public URL বা custom domain বসান।",
    en: "Public CDN URL is empty — uploads may succeed but image links will not work and images will show broken. Add the r2.dev public URL or a custom domain.",
  },
  corsTitle: { bn: "Bucket CORS policy (আবশ্যক)", en: "Bucket CORS policy (required)" },
  corsHelp: {
    bn: "ফাইল ব্রাউজার থেকে সরাসরি bucket-এ যায়, তাই Cloudflare R2 > আপনার bucket > Settings > CORS Policy-তে নিচের policy বসাতেই হবে — না হলে সব সেটিং ঠিক থাকলেও আপলোড হবে না।",
    en: "Files go from the browser straight to the bucket, so this policy must be pasted into Cloudflare R2 > your bucket > Settings > CORS Policy — without it uploads fail even when every setting is correct.",
  },
  copy: { bn: "কপি করুন", en: "Copy" },
  copied: { bn: "কপি হয়েছে", en: "Copied" },
  copyFailed: { bn: "কপি করা যায়নি — নিজে select করে কপি করুন।", en: "Copy failed — select and copy manually." },
  unsavedBlock: {
    bn: "আগে Save করুন — Test সেভ করা সেটিং দিয়ে চলে, unsaved লেখা দিয়ে নয়।",
    en: "Save first — the test runs on saved settings, not unsaved edits.",
  },
  testNetworkFail: {
    bn: "টেস্ট চালানো যায়নি — নেটওয়ার্ক/সার্ভার সমস্যা।",
    en: "The test could not run — network/server problem.",
  },
  lastTest: { bn: "শেষ টেস্ট", en: "Last test" },
  secretSaved: { bn: "✓ সেভ করা আছে (নতুন লিখলে বদলে যাবে)", en: "✓ Saved (typing a new value replaces it)" },
  secretNotSaved: { bn: "✗ এখনো সেভ করা হয়নি", en: "✗ Not saved yet" },
  endpointInvalid: {
    bn: "R2 Endpoint URL ঠিক নয় — https://<account_id>.r2.cloudflarestorage.com আকারে হতে হবে (https:// সহ)। সেভ করা হয়নি।",
    en: "R2 Endpoint URL is invalid — it must look like https://<account_id>.r2.cloudflarestorage.com (with https://). Nothing was saved.",
  },
  cdnInvalid: {
    bn: "Public CDN URL ঠিক নয় — https:// সহ সঠিক URL হতে হবে (যেমন https://pub-xxxx.r2.dev)। সেভ করা হয়নি।",
    en: "Public CDN URL is invalid — it must be a valid URL with https:// (e.g. https://pub-xxxx.r2.dev). Nothing was saved.",
  },
  allOk: {
    bn: "সব ঠিক আছে — মিডিয়া আপলোড কাজ করার কথা।",
    en: "All good — media upload should work.",
  },
} satisfies Record<string, Bilingual>;

interface StorageTestStep {
  id: "config" | "put" | "get" | "public" | "cleanup";
  ok: boolean;
  /** Warning steps (public URL, cleanup) do not fail the whole test. */
  warnOnly?: boolean;
  detail?: string;
}

interface StorageTestState {
  steps: StorageTestStep[];
  warnings: string[];
  checkedAt: string;
}

const WEBHOOK_PATH = "/api/v1/public/meta/webhook";

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
  } catch {
    return true;
  }
}

export default function IntegrationsSettingsPage() {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_B_STRINGS);
  const isBn = locale === "bn";
  const t = (text: Bilingual) => (isBn ? text.bn : text.en);
  const [formData, setFormData] = useState<Record<string, string>>({});
  /** Last loaded/saved values — a card whose fields differ has unsaved
   *  changes, and Test (saved values only) must not run against them. */
  const [loadedValues, setLoadedValues] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [auditReason, setAuditReason] = useState<string>(s.intAuditDefault);
  /** Last real test result per Meta card — inline + timestamp only,
   *  deliberately not persisted (no DB/localStorage invention). */
  const [testResults, setTestResults] = useState<Record<string, MetaTestResult>>({});
  const [webhookUrl, setWebhookUrl] = useState<string>("");
  const [webhookFromEnv, setWebhookFromEnv] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  /** Wave H1: last R2 storage test (per-step), inline only. */
  const [storageTest, setStorageTest] = useState<StorageTestState | null>(null);
  const [corsCopyState, setCorsCopyState] = useState<"idle" | "copied" | "failed">("idle");
  /** Wave H1: secret presence booleans from the settings API
   *  (saved / not saved — values never reach the browser). */
  const [secretPresence, setSecretPresence] = useState<Record<string, boolean>>({});

  useEffect(() => {
    fetch("/api/v1/admin/settings")
      .then((res) => res.json())
      .then((payload) => {
        if (payload?.data) {
          const loaded = { ...payload.data.publicSettings, ...payload.data.integrationValues };
          setLoadedValues((prev) => ({ ...loaded, ...prev }));
          setFormData((prev) => ({ ...loaded, ...prev }));
          if (payload.data.integrationPresence) {
            setSecretPresence(payload.data.integrationPresence);
          }
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Callback URL Meta must call: NEXT_PUBLIC_APP_URL when it is a real
    // public origin, otherwise the domain this admin is being viewed on.
    // A localhost result is shown WITH a warning, never silently.
    const envUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/$/, "");
    if (envUrl && !isLocalUrl(envUrl)) {
      setWebhookUrl(`${envUrl}${WEBHOOK_PATH}`);
      setWebhookFromEnv(true);
    } else {
      setWebhookUrl(`${window.location.origin}${WEBHOOK_PATH}`);
      setWebhookFromEnv(false);
    }
  }, []);

  const copyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    setTimeout(() => setCopyState("idle"), 3000);
  };

  const handleChange = (key: string, value: string) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
  };

  const fieldLabel = (f: FieldDef) => (f.labelKey ? s[f.labelKey] : f.label);
  const fieldPlaceholder = (f: FieldDef) => (f.placeholderKey ? s[f.placeholderKey] : f.placeholder);

  const handleSave = async (card: IntegrationCardDef) => {
    // Wave H1: validate R2 URLs BEFORE saving anything — a malformed
    // endpoint/CDN used to save happily and fail later at upload.
    if (card.id === "r2") {
      const isHttpsUrl = (value: string) => {
        try {
          return new URL(value).protocol === "https:";
        } catch {
          return false;
        }
      };
      const endpoint = (formData["storage.r2.endpoint"] ?? "").trim();
      if (endpoint !== "" && !isHttpsUrl(endpoint)) {
        setStatusMessage({ id: card.id, ok: false, text: t(STORAGE_STRINGS.endpointInvalid) });
        return;
      }
      const cdn = (formData["storage.cdn_url"] ?? "").trim();
      if (cdn !== "" && !isHttpsUrl(cdn)) {
        setStatusMessage({ id: card.id, ok: false, text: t(STORAGE_STRINGS.cdnInvalid) });
        return;
      }
    }
    setSavingId(card.id);
    setStatusMessage(null);
    let allOk = true;
    let errorMsg = "";
    // Wave H1: saving the R2 card also pins storage.provider=r2 —
    // a stray env STORAGE_PROVIDER=s3 otherwise makes the resolver
    // ignore every field on this card.
    const fieldsToSave =
      card.id === "r2"
        ? [...card.fields, { key: "storage.provider", label: "Storage Provider", placeholder: "" }]
        : card.fields;
    for (const field of fieldsToSave) {
      const val = field.key === "storage.provider" ? "r2" : formData[field.key];
      if (val !== undefined && (val !== "" || card.allowEmptySave)) {
        try {
          const res = await fetch("/api/v1/admin/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: field.key, value: val, reason: auditReason || `Configured ${field.key}` }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            allOk = false;
            errorMsg = apiErrorText(data?.error, locale, interpolate(s.intSaveFieldFail, { label: fieldLabel(field) }));
            break;
          }
        } catch {
          allOk = false;
          errorMsg = s.intNetworkSave;
          break;
        }
      }
    }
    setSavingId(null);
    if (allOk) {
      // Saved values become the new baseline for the unsaved-changes
      // check that gates the Meta Test button.
      setLoadedValues((prev) => {
        const next = { ...prev };
        for (const field of card.fields) {
          if (formData[field.key] !== undefined) next[field.key] = formData[field.key];
        }
        return next;
      });
      if (card.id === "r2") {
        setSecretPresence((prev) => {
          const next = { ...prev };
          for (const field of card.fields) {
            if (field.secret && (formData[field.key] ?? "") !== "") next[field.key] = true;
          }
          return next;
        });
      }
      setStatusMessage({ id: card.id, ok: true, text: s.intSaveOk });
    } else {
      setStatusMessage({ id: card.id, ok: false, text: errorMsg || s.intSaveFail });
    }
  };

  /** Real Meta validation (W1 slice B): the server checks the SAVED
   *  credentials against Graph. Unsaved edits block the test instead of
   *  silently testing the old values. */
  const handleTest = async (card: IntegrationCardDef) => {
    if (!card.metaChannel) return;
    const hasUnsaved = card.fields.some(
      (field) => (formData[field.key] ?? "") !== (loadedValues[field.key] ?? ""),
    );
    if (hasUnsaved) {
      setStatusMessage({ id: card.id, ok: false, text: t(META_SETUP_STRINGS.unsavedBlock) });
      return;
    }
    setTestingId(card.id);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/v1/admin/integrations/meta-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: card.metaChannel }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.data) {
        setStatusMessage({
          id: card.id,
          ok: false,
          text: apiErrorText(payload?.error, locale, t(META_SETUP_STRINGS.testNetworkFail)),
        });
        return;
      }
      setTestResults((prev) => ({ ...prev, [card.id]: payload.data as MetaTestResult }));
    } catch {
      setStatusMessage({ id: card.id, ok: false, text: t(META_SETUP_STRINGS.testNetworkFail) });
    } finally {
      setTestingId(null);
    }
  };

  /** Wave H1: real R2 test. Server resolves SAVED config + mints
   *  presigned URLs; this browser then PUTs/GETs the test object
   *  exactly like a media upload, so CORS is truly exercised. */
  const handleStorageTest = async (card: IntegrationCardDef) => {
    const hasUnsaved = card.fields.some(
      (field) => (formData[field.key] ?? "") !== (loadedValues[field.key] ?? ""),
    );
    if (hasUnsaved) {
      setStatusMessage({ id: card.id, ok: false, text: t(STORAGE_STRINGS.unsavedBlock) });
      return;
    }
    setTestingId(card.id);
    setStatusMessage(null);
    setStorageTest(null);
    const steps: StorageTestStep[] = [];
    const describeHttp = async (res: Response) => {
      const body = await res.text().catch(() => "");
      const code = /<Code>([\s\S]*?)<\/Code>/.exec(body)?.[1]?.trim();
      const message = /<Message>([\s\S]*?)<\/Message>/.exec(body)?.[1]?.trim();
      const detail = [code, message].filter(Boolean).join(": ");
      return `${t(STORAGE_STRINGS.httpFail)} (HTTP ${res.status}${detail ? `, ${detail}` : ""})`;
    };
    try {
      const res = await fetch("/api/v1/admin/integrations/storage-test", { method: "POST" });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.data) {
        setStatusMessage({
          id: card.id,
          ok: false,
          text: apiErrorText(payload?.error, locale, t(STORAGE_STRINGS.testNetworkFail)),
        });
        return;
      }
      const data = payload.data as {
        ok: boolean;
        checkedAt: string;
        warnings?: string[];
        detail?: string;
        testObject?: {
          putUrl: string;
          getUrl: string;
          deleteUrl: string;
          publicUrl: string;
          contentType: string;
          body: string;
        };
      };
      const warnings = data.warnings ?? [];
      if (!data.ok || !data.testObject) {
        steps.push({ id: "config", ok: false, detail: data.detail });
        setStorageTest({ steps, warnings, checkedAt: data.checkedAt });
        return;
      }
      steps.push({ id: "config", ok: true });
      const obj = data.testObject;
      // PUT — the step CORS blocks.
      try {
        const putRes = await fetch(obj.putUrl, {
          method: "PUT",
          headers: { "Content-Type": obj.contentType },
          body: obj.body,
        });
        steps.push(
          putRes.ok
            ? { id: "put", ok: true }
            : { id: "put", ok: false, detail: await describeHttp(putRes) },
        );
      } catch {
        steps.push({ id: "put", ok: false, detail: t(STORAGE_STRINGS.corsBlocked) });
      }
      if (steps[steps.length - 1]?.ok) {
        // Signed GET read-back.
        try {
          const getRes = await fetch(obj.getUrl);
          steps.push(
            getRes.ok
              ? { id: "get", ok: true }
              : { id: "get", ok: false, detail: await describeHttp(getRes) },
          );
        } catch {
          steps.push({ id: "get", ok: false, detail: t(STORAGE_STRINGS.corsBlocked) });
        }
        // Public URL (warning only: upload works, images may break).
        try {
          const pubRes = await fetch(obj.publicUrl, { cache: "no-store" });
          steps.push(
            pubRes.ok
              ? { id: "public", ok: true, warnOnly: true }
              : { id: "public", ok: false, warnOnly: true, detail: t(STORAGE_STRINGS.publicFail) },
          );
        } catch {
          steps.push({ id: "public", ok: false, warnOnly: true, detail: t(STORAGE_STRINGS.publicFail) });
        }
        // Cleanup (warning only).
        try {
          const delRes = await fetch(obj.deleteUrl, { method: "DELETE" });
          steps.push(
            delRes.ok || delRes.status === 404
              ? { id: "cleanup", ok: true, warnOnly: true }
              : { id: "cleanup", ok: false, warnOnly: true, detail: t(STORAGE_STRINGS.cleanupFail) },
          );
        } catch {
          steps.push({ id: "cleanup", ok: false, warnOnly: true, detail: t(STORAGE_STRINGS.cleanupFail) });
        }
      }
      setStorageTest({ steps, warnings, checkedAt: data.checkedAt });
    } catch {
      setStatusMessage({ id: card.id, ok: false, text: t(STORAGE_STRINGS.testNetworkFail) });
    } finally {
      setTestingId(null);
    }
  };

  const corsPolicyJson = () =>
    JSON.stringify(
      [
        {
          AllowedOrigins: [typeof window !== "undefined" ? window.location.origin : "https://your-store.com"],
          AllowedMethods: ["PUT", "GET", "DELETE", "HEAD"],
          AllowedHeaders: ["content-type"],
          MaxAgeSeconds: 3600,
        },
      ],
      null,
      2,
    );

  const copyCorsPolicy = async () => {
    try {
      await navigator.clipboard.writeText(corsPolicyJson());
      setCorsCopyState("copied");
    } catch {
      setCorsCopyState("failed");
    }
    setTimeout(() => setCorsCopyState("idle"), 3000);
  };

  const formatCheckedAt = (iso: string) =>
    new Intl.DateTimeFormat(isBn ? "bn-BD" : "en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));

  return (
    <div className="space-y-6">
      <PageHeader title={s.intTitle} description={s.intDesc} />

      <Card className="p-4 bg-surface-subtle border border-border-subtle flex flex-col sm:flex-row items-center gap-3">
        <label className="text-xs font-semibold text-text-muted shrink-0">{s.intAuditReason}</label>
        <Input
          value={auditReason}
          onChange={(e) => setAuditReason(e.target.value)}
          placeholder={s.intAuditPlaceholder}
          className="text-sm bg-surface"
        />
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {MODULE_LINKS.map((mod) => (
          <Link key={mod.href} href={mod.href} className="group block">
            <Card className="p-4 h-full border border-border-subtle hover:border-primary transition duration-150 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-semibold text-sm text-text-primary group-hover:text-primary transition">
                    {isBn ? mod.titleBn : mod.titleEn}
                  </h3>
                  <Badge tone="brand">{s[mod.badgeKey]}</Badge>
                </div>
                <p className="text-xs text-text-muted line-clamp-2">{s[mod.descKey]}</p>
              </div>
              <span className="text-xs text-primary font-medium mt-3 inline-flex items-center gap-1 group-hover:translate-x-1 transition duration-150">
                {s.intManage}
              </span>
            </Card>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {INTEGRATIONS.map((card) => {
          const isSaving = savingId === card.id;
          const isTesting = testingId === card.id;
          const msg = statusMessage?.id === card.id ? statusMessage : null;
          const title = isBn ? (TITLES_BN[card.id] ?? card.titleEnText) : card.titleEnText;
          const subtitle = isBn ? card.titleEnText : (TITLES_BN[card.id] ?? "");
          const description = card.metaChannel
            ? t(META_CARD_DESCRIPTIONS[card.metaChannel])
            : card.descKey
              ? s[card.descKey]
              : "";
          const testResult = card.metaChannel ? testResults[card.id] : undefined;
          return (
            <Card key={card.id} className="min-w-0 p-4 sm:p-6 border border-border-subtle flex flex-col justify-between">
              <div className="min-w-0">
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div className="min-w-0">
                    <h2 className="font-semibold text-base text-text-primary">{title}</h2>
                    <span className="text-xs text-text-muted">{subtitle}</span>
                  </div>
                  {card.metaChannel ? (
                    testResult ? (
                      <Badge
                        tone={testResult.ok ? (testResult.verifiedByProvider ? "success" : "warning") : "danger"}
                        dot
                      >
                        {testResult.ok
                          ? t(
                              testResult.verifiedByProvider
                                ? META_SETUP_STRINGS.testOkBadge
                                : META_SETUP_STRINGS.testPresenceBadge,
                            )
                          : t(META_SETUP_STRINGS.testFailBadge)}
                      </Badge>
                    ) : (
                      <Badge tone="neutral">{t(META_SETUP_STRINGS.notTested)}</Badge>
                    )
                  ) : (
                    <Badge tone="neutral">{s.intInfra}</Badge>
                  )}
                </div>
                <p className="text-xs text-text-muted mb-5">{description}</p>

                {card.metaChannel === "core" && (
                  <div className="mb-5 space-y-2 rounded-xl bg-surface-2 p-3 ring-1 ring-inset ring-black/5 dark:ring-white/10">
                    <label htmlFor="meta-webhook-url" className="block text-xs font-medium text-text-primary">
                      {t(META_SETUP_STRINGS.webhookUrlLabel)}
                    </label>
                    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                      <input
                        id="meta-webhook-url"
                        readOnly
                        value={webhookUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 font-mono text-xs text-text-primary"
                      />
                      <Button type="button" variant="outline" size="sm" onClick={copyWebhookUrl} className="shrink-0">
                        {copyState === "copied" ? t(META_SETUP_STRINGS.copied) : t(META_SETUP_STRINGS.copy)}
                      </Button>
                    </div>
                    <p className="text-xs text-text-muted">
                      {t(webhookFromEnv ? META_SETUP_STRINGS.urlFromEnv : META_SETUP_STRINGS.urlFromOrigin)}
                    </p>
                    {webhookUrl && isLocalUrl(webhookUrl) && (
                      <p role="alert" className="rounded-lg bg-warning-soft p-2.5 text-xs text-warning-solid">
                        {t(META_SETUP_STRINGS.localhostWarning)}
                      </p>
                    )}
                    {copyState === "failed" && (
                      <p role="alert" className="text-xs text-danger">
                        {t(META_SETUP_STRINGS.copyFailed)}
                      </p>
                    )}
                    <p className="text-xs text-text-muted">{t(META_SETUP_STRINGS.flagNote)}</p>
                  </div>
                )}

                <div className="space-y-4">
                  {card.fields.map((field) => (
                    <div key={field.key} className="space-y-1">
                      <label className="block text-xs font-medium text-text-primary">{fieldLabel(field)}</label>
                      <Input
                        type={field.secret ? "password" : "text"}
                        value={formData[field.key] ?? field.defaultValue ?? ""}
                        onChange={(e) => handleChange(field.key, e.target.value)}
                        placeholder={fieldPlaceholder(field)}
                        className="text-sm font-mono"
                      />
                      {field.hint && <p className="text-xs text-text-muted">{t(field.hint)}</p>}
                      {card.id === "r2" && field.secret && (
                        <p
                          className={`text-xs ${
                            secretPresence[field.key] ||
                            (field.key === "storage.r2.access_key_id" && secretPresence["storage.r2.access_key"]) ||
                            (field.key === "storage.r2.secret_access_key" && secretPresence["storage.r2.secret_key"])
                              ? "text-success-solid"
                              : "text-warning-solid"
                          }`}
                        >
                          {secretPresence[field.key] ||
                          (field.key === "storage.r2.access_key_id" && secretPresence["storage.r2.access_key"]) ||
                          (field.key === "storage.r2.secret_access_key" && secretPresence["storage.r2.secret_key"])
                            ? t(STORAGE_STRINGS.secretSaved)
                            : t(STORAGE_STRINGS.secretNotSaved)}
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {card.id === "r2" && (
                  <div className="mt-5 space-y-3">
                    {(formData["storage.cdn_url"] ?? "").trim() === "" && (
                      <p role="alert" className="rounded-lg bg-warning-soft p-2.5 text-xs text-warning-solid">
                        {t(STORAGE_STRINGS.cdnEmptyWarn)}
                      </p>
                    )}
                    <details className="rounded-xl ring-1 ring-inset ring-black/5 dark:ring-white/10" open>
                      <summary className="flex min-h-[44px] cursor-pointer items-center px-3 text-sm font-medium text-text-primary">
                        {t(STORAGE_STRINGS.corsTitle)}
                      </summary>
                      <div className="space-y-2 px-3 pb-3">
                        <p className="text-xs leading-relaxed text-text-muted">{t(STORAGE_STRINGS.corsHelp)}</p>
                        <pre className="overflow-x-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-relaxed text-text-primary">
                          {corsPolicyJson()}
                        </pre>
                        <div className="flex items-center gap-2">
                          <Button type="button" variant="outline" size="sm" onClick={copyCorsPolicy}>
                            {corsCopyState === "copied" ? t(STORAGE_STRINGS.copied) : t(STORAGE_STRINGS.copy)}
                          </Button>
                          {corsCopyState === "failed" && (
                            <span role="alert" className="text-xs text-danger">
                              {t(STORAGE_STRINGS.copyFailed)}
                            </span>
                          )}
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {card.metaChannel && (
                  <details className="mt-5 rounded-xl ring-1 ring-inset ring-black/5 dark:ring-white/10">
                    <summary className="flex min-h-[44px] cursor-pointer items-center px-3 text-sm font-medium text-text-primary">
                      {t(META_SETUP_STRINGS.guideTitle)}
                    </summary>
                    <ol className="list-decimal space-y-2 px-3 pb-3 pl-8 text-xs leading-relaxed text-text-muted">
                      {(isBn
                        ? META_SETUP_GUIDES[card.metaChannel].bn
                        : META_SETUP_GUIDES[card.metaChannel].en
                      ).map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>

              <div className="mt-6 pt-4 border-t border-border-subtle">
                {testResult && (
                  <div
                    role="status"
                    className={`mb-3 rounded-xl p-3 text-xs ring-1 ring-inset ring-black/5 dark:ring-white/10 ${
                      testResult.ok
                        ? testResult.verifiedByProvider
                          ? "bg-success-soft text-success-solid"
                          : "bg-warning-soft text-warning-solid"
                        : "bg-danger-soft text-danger"
                    }`}
                  >
                    <p className="break-words">{t(testResult.detail)}</p>
                    <p className="mt-1.5 opacity-80">
                      {t(META_SETUP_STRINGS.lastTest)}: {formatCheckedAt(testResult.checkedAt)}
                    </p>
                  </div>
                )}
                {card.id === "r2" && storageTest && (
                  <div
                    role="status"
                    className="mb-3 space-y-1.5 rounded-xl bg-surface-2 p-3 text-xs ring-1 ring-inset ring-black/5 dark:ring-white/10"
                  >
                    {storageTest.steps.map((step) => (
                      <div key={step.id}>
                        <p className={step.ok ? "text-success-solid" : step.warnOnly ? "text-warning-solid" : "text-danger"}>
                          {step.ok ? "✓" : step.warnOnly ? "⚠" : "✗"}{" "}
                          {t(
                            step.id === "config"
                              ? STORAGE_STRINGS.stepConfig
                              : step.id === "put"
                                ? STORAGE_STRINGS.stepPut
                                : step.id === "get"
                                  ? STORAGE_STRINGS.stepGet
                                  : step.id === "public"
                                    ? STORAGE_STRINGS.stepPublic
                                    : STORAGE_STRINGS.stepCleanup,
                          )}
                        </p>
                        {step.detail && <p className="mt-0.5 break-words pl-4 text-text-muted">{step.detail}</p>}
                      </div>
                    ))}
                    {storageTest.warnings.map((warning) => (
                      <p key={warning} className="break-words text-warning-solid">
                        ⚠ {warning}
                      </p>
                    ))}
                    {storageTest.steps.every((step) => step.ok) && (
                      <p className="font-medium text-success-solid">{t(STORAGE_STRINGS.allOk)}</p>
                    )}
                    <p className="opacity-80">
                      {t(STORAGE_STRINGS.lastTest)}: {formatCheckedAt(storageTest.checkedAt)}
                    </p>
                  </div>
                )}
                {msg && (
                  <div
                    role="status"
                    className={`mb-3 rounded-xl p-2.5 text-xs ring-1 ring-inset ring-black/5 dark:ring-white/10 ${
                      msg.ok ? "bg-success-soft text-success-solid" : "bg-danger-soft text-danger"
                    }`}
                  >
                    {msg.text}
                  </div>
                )}
                {card.metaChannel && (
                  <p className="mb-2 text-xs text-text-muted">{t(META_SETUP_STRINGS.testSavedOnly)}</p>
                )}
                {card.id === "r2" && (
                  <p className="mb-2 text-xs text-text-muted">{t(STORAGE_STRINGS.testSavedOnly)}</p>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {card.metaChannel && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isTesting || isSaving}
                      onClick={() => handleTest(card)}
                    >
                      {isTesting ? s.intTesting : s.intTest}
                    </Button>
                  )}
                  {card.id === "r2" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isTesting || isSaving}
                      onClick={() => handleStorageTest(card)}
                    >
                      {isTesting ? s.intTesting : s.intTest}
                    </Button>
                  )}
                  <Button type="button" size="sm" disabled={isSaving || isTesting} onClick={() => handleSave(card)}>
                    {isSaving ? s.intSaving : s.intSaveBtn}
                  </Button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
