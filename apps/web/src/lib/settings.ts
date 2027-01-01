/**
 * Settings — typed key-value store, server-side only.
 *
 * Resolution order (this is the admin-configurable contract):
 *   1. Admin Settings row in the DB (encrypted if secret)  → override
 *   2. Environment variable (default / fallback)
 *   3. Built-in default below
 *
 * This is how Storage (R2), Email (Resend + SMTP), SMS (all providers),
 * Payment (all methods) and Courier (all providers) will later be
 * admin-configurable. NO provider credential is hardcoded here and no
 * credential may be returned by a "safe" getter — use
 * getIntegrationConfigWithSecrets() only inside a server-side adapter,
 * never in an API response or a client component.
 *
 * Encryption: AES-256-GCM. The key comes from SETTINGS_ENCRYPTION_KEY in
 * .env.local (a 64-hex-char / 32-byte key, generated once, never committed).
 * If the key is missing, encrypting a secret throws — secrets are never
 * silently stored as plaintext.
 *
 * Cache: settings are cached (Redis in production, in-memory Map fallback
 * for local dev only). setSetting() always invalidates the cache key.
 */
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "./audit";
import { TRACKING_SETTING_KEYS } from "../tracking/settings";
import {
  TIER_THRESHOLDS_SETTING_KEY,
  validateTierThresholds,
} from "../loyalty/tier-config";

export type SettingCategory =
  | "general"
  | "storage"
  | "email"
  | "sms"
  | "payment"
  | "courier"
  | "notification"
  | "branding"
  | "seo"
  | "accounting"
  | "ai";

export const STORAGE_PROVIDERS = ["r2", "s3"] as const;
export const EMAIL_PROVIDERS = ["resend", "smtp"] as const;
export const SMS_PROVIDERS = ["bulksmsbd", "sslwireless", "greenweb"] as const;
export const PAYMENT_PROVIDERS = [
  "cod", "bkash", "nagad", "rocket", "upay", "sslcommerz", "aamarpay", "shurjopay", "stripe", "paypal",
] as const;
export const COURIER_PROVIDERS = ["steadfast", "pathao", "redx", "paperfly", "ecourier"] as const;

export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];
export type SmsProvider = (typeof SMS_PROVIDERS)[number];
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];
export type CourierProvider = (typeof COURIER_PROVIDERS)[number];

/** Built-in defaults. Env values override these; DB rows override env. */
export const SETTING_DEFAULTS: Record<string, { category: SettingCategory; value: string; isPublic: boolean }> = {
  "general.locale": { category: "general", value: "bn", isPublic: true },
  "general.currency": { category: "general", value: "BDT", isPublic: true },
  "general.timezone": { category: "general", value: "Asia/Dhaka", isPublic: true },
  "general.store_name": { category: "general", value: "", isPublic: true },
  // Footer developer credit (owner request 2027-01-01): "Design &
  // Development: Faysal Molla" -> /developers. Default ON; only the
  // Developer account can change it (feature_flags.activate gate in
  // the settings API + card) — Admin/Owner get no off option. This
  // is developer credit, not platform branding (which stays removed).
  "general.show_developer_credit": { category: "general", value: "true", isPublic: true },
  "branding.logo_url": { category: "branding", value: "", isPublic: true },
  "branding.favicon_url": { category: "branding", value: "", isPublic: true },
  // Media Library watermark (wave M6 — src/media/watermark.ts). When
  // enabled, the browser rendition pipeline stamps the store's mark
  // onto the medium + large renditions of NEW uploads and of
  // renditions regenerated from the library — never the thumb and
  // never the stored original, which always stays clean. The mark is
  // branding.logo_url when set, otherwise the store name as text.
  // opacity is a 0..1 fraction; scale is the mark's width as a
  // PERCENT of the rendition width; position is one of bottom-right /
  // bottom-left / centre. Readers fail safe: an unparsable stored
  // value falls back to these defaults (the call_center.* pattern).
  // The category enum has no "media" member, so these ride "general"
  // via settingCategoryForKey's unlisted-prefix fallback. Not public:
  // the admin rendition pipeline reads the resolved config through
  // the media.view-gated GET /api/v1/admin/media/watermark.
  // AI media seams (wave M8 — src/media/ai.ts). Alt-text
  // suggestions and background removal run through ADMIN-CONFIGURED
  // providers only: every key below defaults empty = NOT configured,
  // in which case the media library hides both actions entirely and
  // the API answers an honest NOT_CONFIGURED — nothing is generated
  // locally, templated, or faked. These keys are deliberately
  // SEPARATE from the content-AI keys (ai.api_key / general.ai.*): a
  // shop may use a different provider for images than for copy.
  // media.ai_api_key + media.bgremove_api_key are secrets by the
  // suffix rule in isSecretSettingKey() ("api_key") — stored
  // encrypted, never returned by any settings read. Provider choice:
  // "" (none) / "openai" / "custom" (any OpenAI-compatible
  // chat-completions endpoint, via media.ai_base_url).
  "media.ai_provider": { category: "general", value: "", isPublic: false },
  "media.ai_api_key": { category: "general", value: "", isPublic: false },
  "media.ai_model": { category: "general", value: "gpt-4o-mini", isPublic: false },
  "media.ai_base_url": { category: "general", value: "", isPublic: false },
  // Background removal (wave M8): a generic multipart-POST provider
  // contract — the server POSTs media.bgremove_endpoint with the
  // image in the form field "image_file" and the API key in the
  // header named by media.bgremove_api_key_header (default
  // "X-Api-Key", the remove.bg / Photoroom convention); the endpoint
  // must answer 200 with the cut-out image bytes (PNG expected).
  // Empty endpoint or empty key = not configured.
  "media.bgremove_endpoint": { category: "general", value: "", isPublic: false },
  "media.bgremove_api_key": { category: "general", value: "", isPublic: false },
  "media.bgremove_api_key_header": { category: "general", value: "X-Api-Key", isPublic: false },
  "media.watermark_enabled": { category: "general", value: "false", isPublic: false },
  "media.watermark_opacity": { category: "general", value: "0.35", isPublic: false },
  "media.watermark_position": { category: "general", value: "bottom-right", isPublic: false },
  "media.watermark_scale": { category: "general", value: "22", isPublic: false },
  "general.support_phone": { category: "general", value: "", isPublic: true },
  "general.support_email": { category: "general", value: "", isPublic: true },
  "general.store_address": { category: "general", value: "", isPublic: true },
  // Business identity (identity core slice — resolver
  // src/identity/business-identity.ts, edited in Admin → Settings →
  // Store Branding & Profile). All public display data: tagline
  // feeds theme header/footer props + the SEO description fallback
  // (src/seo/store.ts); whatsapp_number is the dedicated floating-
  // WhatsApp number (ChatBubble via the storefront shell, falling
  // back to general.support_phone when empty); trade_licence feeds
  // theme footer props + the JSON-LD Organization identifier; the
  // social.* profile URLs feed theme footer/header props + JSON-LD
  // sameAs. The category enum has no "social" member, so social.*
  // rides "general" (settingCategoryForKey's unlisted-prefix
  // fallback, like meta.* / call_center.*). Empty = not configured:
  // consumers hide the field, never invent a value.
  "general.tagline": { category: "general", value: "", isPublic: true },
  "general.whatsapp_number": { category: "general", value: "", isPublic: true },
  "general.trade_licence": { category: "general", value: "", isPublic: true },
  "social.facebook_url": { category: "general", value: "", isPublic: true },
  "social.instagram_url": { category: "general", value: "", isPublic: true },
  "social.youtube_url": { category: "general", value: "", isPublic: true },
  "social.tiktok_url": { category: "general", value: "", isPublic: true },
  // Store-level SEO defaults (SEO wave, 2026-12-06 — src/seo/store.ts).
  // Descriptions + the default OG image are public-safe (they are
  // printed into the storefront's own meta tags); the Search Console
  // verification token is only ever read server-side into a meta tag,
  // so it stays non-public like the other verification values.
  "seo.default_description_bn": { category: "seo", value: "", isPublic: true },
  "seo.default_description_en": { category: "seo", value: "", isPublic: true },
  "seo.default_og_image": { category: "seo", value: "", isPublic: true },
  "seo.gsc_verification": { category: "seo", value: "", isPublic: false },
  // EMI display (ADV-18B — src/marketing/emi.ts). DISPLAY ONLY: no
  // gateway, no change to amounts charged; the breakdown is computed
  // from these values and labelled as bank-card terms. months is a
  // comma list of tenures; surcharge_bps applies once over the tenure.
  // Real EMI (2026-12-13) lives in the payments.emi.config JSON doc
  // (src/payments/emi/, Admin > Settings > EMI, module.emi flag) —
  // deliberately NOT registered here so the generic settings POST can
  // never write an unvalidated EMI price book. These legacy keys stay
  // as the display fallback while module.emi is OFF.
  "payments.emi.enabled": { category: "payment", value: "false", isPublic: false },
  "payments.emi.months": { category: "payment", value: "3,6,12", isPublic: false },
  "payments.emi.surcharge_bps": { category: "payment", value: "0", isPublic: false },
  "payments.emi.min_order_poisha": { category: "payment", value: "0", isPublic: false },
  "general.store_bin": { category: "general", value: "", isPublic: false },
  "storage.provider": { category: "storage", value: "r2", isPublic: false },
  "storage.cdn_url": { category: "storage", value: "", isPublic: true },
  "email.provider": { category: "email", value: "resend", isPublic: false },
  "email.from_name": { category: "email", value: "", isPublic: true },
  // Sender ADDRESS for the ADV-3 email transport (src/email/config.ts).
  // Empty = NOT configured: with no from-address the transport honestly
  // resolves to not-configured and queued lifecycle emails SKIP.
  "email.from_address": { category: "email", value: "", isPublic: false },
  "sms.provider": { category: "sms", value: "", isPublic: false },
  "sms.sender_id": { category: "sms", value: "", isPublic: false },
  // Fallback gateway for ADV-2 (src/integrations/sms-resolver.ts):
  // when the active provider is not configured (disabled or missing
  // credentials) but the fallback is, sends route through the fallback.
  // Per-provider credentials/enabled ride the provider-scoped pattern
  // (sms.<provider>.api_key / api_token / token / sid / sender_id /
  // enabled) — see sms-resolver.ts for the required-field table.
  "sms.fallback_provider": { category: "sms", value: "", isPublic: false },
  // Web Push VAPID keys (Wave 3A — src/platform/push-server.ts
  // resolveVapidConfig). Settings-first, env fallback
  // (WEB_PUSH_VAPID_PUBLIC_KEY / PRIVATE_KEY / SUBJECT), per field —
  // the wave-1D Meilisearch pattern. private_key is a secret by the
  // suffix rule in isSecretSettingKey() ("private_key" is a listed
  // suffix) and is stored encrypted; the public key is NOT a secret
  // (it is served to every browser by /api/v1/public/push/config) and
  // subject is plain config. ALL default empty = NOT configured:
  // lifecycle pushes resolve to the honest NOT_CONFIGURED skip and
  // the subscribe UI says so — nothing is ever reported sent.
  "notification.web_push.public_key": { category: "notification", value: "", isPublic: false },
  "notification.web_push.private_key": { category: "notification", value: "", isPublic: false },
  "notification.web_push.subject": { category: "notification", value: "", isPublic: false },
  // Meta / F-commerce channel credentials (ADV-6 — src/inbox/meta-channels.ts).
  // The category enum has no "meta" member, so these ride "general"
  // (settingCategoryForKey's fallback for unlisted prefixes, exactly
  // like call_center.* / orders.*). app_secret + every *_token key is
  // a secret by the suffix rule in isSecretSettingKey() and is stored
  // encrypted; ids are plain config. ALL default empty = NOT
  // configured: the Meta webhook endpoint stays closed (404) and
  // channelsLive stays false until the fields a channel needs exist.
  "meta.app_id": { category: "general", value: "", isPublic: false },
  "meta.app_secret": { category: "general", value: "", isPublic: false },
  "meta.webhook_verify_token": { category: "general", value: "", isPublic: false },
  "meta.page_id": { category: "general", value: "", isPublic: false },
  "meta.page_access_token": { category: "general", value: "", isPublic: false },
  "meta.waba_id": { category: "general", value: "", isPublic: false },
  "meta.whatsapp_phone_number_id": { category: "general", value: "", isPublic: false },
  "meta.whatsapp_access_token": { category: "general", value: "", isPublic: false },
  "meta.ig_id": { category: "general", value: "", isPublic: false },
  // Google customer sign-in (ADV-15 — src/customer-auth/google.ts).
  // client_secret is a secret by the suffix rule in
  // isSecretSettingKey() ("client_secret" is a listed suffix) and is
  // stored encrypted; the client id is plain config. BOTH default
  // empty = NOT configured: the Google start route answers 503 and
  // the login page does not render the Google button at all.
  "auth.google.client_id": { category: "general", value: "", isPublic: false },
  "auth.google.client_secret": { category: "general", value: "", isPublic: false },
  // Facebook customer sign-in (ADV-15 remainder —
  // src/customer-auth/facebook.ts). app_secret is a secret by the
  // suffix rule in isSecretSettingKey() ("secret" is a listed
  // suffix) and is stored encrypted; the app id is plain config.
  // BOTH default empty = NOT configured: the Facebook start route
  // answers 503 and the login page does not render the button.
  // NOTE: these are the *consumer Facebook Login* credentials of a
  // Meta app — separate from the meta.* Page/WhatsApp keys above.
  "auth.facebook.app_id": { category: "general", value: "", isPublic: false },
  "auth.facebook.app_secret": { category: "general", value: "", isPublic: false },
  // VAT rate in basis points (1500 = 15%). EMPTY default = NOT
  // configured — there is deliberately no built-in rate: order creation
  // records a VAT split (Order.vatPoisha / vatRateBps) only while this
  // key holds a valid rate in the DB; the ERP sales-VAT report reads
  // only orders that carry a recorded split.
  "accounting.vat_rate_bps": { category: "accounting", value: "", isPublic: false },
  "ai.api_key": { category: "ai", value: "", isPublic: false },
  // Support ticket SLA targets, in HOURS (ADV-16 remainder —
  // src/support/sla.ts). First-response = creation → first STAFF
  // message; resolution = creation → CLOSED. Computed at READ time
  // from the ticket row + message thread (no background job, no
  // stored timer), so these values apply retroactively to every
  // open ticket the moment they change.
  "support.sla_first_response_hours": { category: "general", value: "4", isPublic: false },
  "support.sla_resolution_hours": { category: "general", value: "48", isPublic: false },
  // Call-center SLA thresholds, in minutes (C2 supervisor console). A
  // PENDING_ORDER confirmation task still unattempted this long after
  // creation is an SLA breach on the supervisor board; same for a
  // FAILED_DELIVERY rescue task. Plain built-in defaults — the
  // supervisor store falls back to the same numbers when a stored
  // value is missing or not a positive integer. Registered so
  // setSetting() accepts them (the category enum has no call-center
  // member; settingCategoryForKey falls back to "general" for this
  // prefix, exactly as it does for any unlisted prefix).
  "call_center.sla_confirm_minutes": { category: "general", value: "30", isPublic: false },
  "call_center.sla_rescue_minutes": { category: "general", value: "60", isPublic: false },
  // Call-center follow-up automation (C4 — src/callcenter/automation.ts).
  // All four are read at decision/send time so an admin edit takes
  // effect on the next outcome without a redeploy. The automation
  // itself is gated by the module.call_center_automation kill-switch
  // flag (seeded OFF), independent of these values.
  // Minutes after a NO_ANSWER outcome before the "we tried to reach
  // you" SMS goes out (0 = immediately).
  "call_center.auto_sms_no_answer_minutes": { category: "general", value: "15", isPublic: false },
  // Minutes BEFORE a scheduled callback at which the reminder SMS
  // goes out (if that moment is already past, it sends immediately).
  "call_center.callback_reminder_minutes": { category: "general", value: "10", isPublic: false },
  // Legal calling window (Asia/Dhaka) for no-answer retries: a retry
  // time landing outside [start, end) is clamped to the next window
  // opening. Whole hours, 0-23.
  "call_center.calling_start_hour": { category: "general", value: "9", isPublic: false },
  "call_center.calling_end_hour": { category: "general", value: "21", isPublic: false },
  // Shipping engine (doc 17 O2 — src/checkout/shipping.ts). Rates are
  // integer poisha; reads fall back to these defaults, which are the
  // pre-O2 hardcoded charges. Registered so setSetting() accepts them
  // (the category enum has no shipping member; they live under
  // "general" like the call-center keys). isPublic: rates are price
  // config, not secrets. weight_slabs is a JSON array of
  // { upToGrams, addPoisha } bands — empty = no weight component;
  // the exact slab semantics are documented in
  // src/checkout/shipping-core.ts.
  "shipping.inside_dhaka_poisha": { category: "general", value: "6000", isPublic: true },
  "shipping.outside_dhaka_poisha": { category: "general", value: "12000", isPublic: true },
  "shipping.pickup_poisha": { category: "general", value: "0", isPublic: true },
  // Subtotal (poisha) at/above which delivery is free. 0 = OFF.
  "shipping.free_above_poisha": { category: "general", value: "0", isPublic: true },
  // Flat COD handling fee (poisha), added by the caller for COD only.
  "shipping.cod_fee_poisha": { category: "general", value: "0", isPublic: true },
  "shipping.weight_slabs": { category: "general", value: "", isPublic: true },
  // Call-center data retention (C7 / doc 15 R6.2 —
  // src/callcenter/retention.ts). Call-log free text (note/qaComment)
  // and terminal-task PII (full phone, name, note) older than this
  // many calendar months are anonymized by the retention job; outcomes,
  // dispositions, scores and timestamps are kept so reporting survives.
  "call_center.log_retention_months": { category: "general", value: "12", isPublic: false },
  // F-commerce order bot v1 (doc 22 ADV-6 part 3 — src/inbox/bot.ts).
  // The bot (parser + rules, NO LLM) auto-builds an order draft from a
  // conversation's messages for staff one-tap confirm. It runs ONLY
  // when the module.f_commerce feature flag is ON AND this setting is
  // "true" — default OFF, so installing the code changes nothing until
  // an admin deliberately enables the bot.
  "f_commerce.bot_enabled": { category: "general", value: "false", isPublic: false },
  // Inbox programme W4-W7 (2026-12-11): automation + follow-up config.
  "f_commerce.auto_reply_enabled": { category: "general", value: "false", isPublic: false },
  "f_commerce.working_start_hour": { category: "general", value: "9", isPublic: false },
  "f_commerce.working_end_hour": { category: "general", value: "21", isPublic: false },
  "f_commerce.follow_up_hours": { category: "general", value: "24", isPublic: false },
  // Reseller tier engine (ADV-12, src/reseller/tiers.ts). JSON maps keyed
  // by tier name; invalid/missing fields fall back per-field to the
  // built-in defaults in DEFAULT_TIER_CONFIG. Rates are basis points;
  // thresholds are LIFETIME EARNED COMMISSION in poisha needed to reach
  // the tier (BRONZE is always 0).
  "reseller.tiers.rates_bps": {
    category: "general",
    value: "{\"BRONZE\":500,\"SILVER\":750,\"GOLD\":1000,\"PLATINUM\":1250}",
    isPublic: false,
  },
  "reseller.tiers.thresholds_poisha": {
    category: "general",
    value: "{\"BRONZE\":0,\"SILVER\":2500000,\"GOLD\":10000000,\"PLATINUM\":50000000}",
    isPublic: false,
  },
  // Inventory depth (ADV-20, src/inventory/analytics.ts +
  // src/inventory/reorder.ts; surfaces gated by module.inventory_depth).
  // Days without a sale before a stocked variant counts as dead stock.
  "inventory.dead_stock_days": { category: "general", value: "90", isPublic: false },
  // Days ahead the expiring-soon batch list looks (doc 22 acceptance: 30).
  "inventory.expiry_warning_days": { category: "general", value: "30", isPublic: false },
  // Auto-reorder fallbacks. A variant is a reorder candidate when its
  // canonical stock (ProductVariant.stock) is at/below its point:
  // per-variant override (inventory.reorder.overrides JSON) → default.
  // Empty default_point = no global rule (overrides only).
  "inventory.reorder.default_point": { category: "general", value: "", isPublic: false },
  "inventory.reorder.default_qty": { category: "general", value: "", isPublic: false },
  // Supplier used when neither a per-variant override nor the variant's
  // own purchase history names one. Empty = such variants are skipped
  // with a no_supplier report entry, never guessed.
  "inventory.reorder.default_supplier_id": { category: "general", value: "", isPublic: false },
  // JSON map: { "<variantId>": { "point": 10, "qty": 50,
  // "supplierId": "..." } } — every field optional per variant.
  "inventory.reorder.overrides": { category: "general", value: "{}", isPublic: false },
  // Scheduled auto-reorder (Wave D): when exactly "true", the worker's
  // daily inventory-auto-reorder sweep runs the same runAutoReorder()
  // engine the manual route triggers (src/inventory/auto-reorder-sweep.ts).
  // Opt-in, default OFF — drafts are only ever created, never sent.
  "inventory.auto_reorder_enabled": { category: "general", value: "false", isPublic: false },
  // Pricing groups (ADV-18, src/marketing/membership-tiers.ts;
  // renamed Phase 3 — the ONE customer tier is lifetime-points based,
  // src/loyalty/tier.ts; this ladder only prices checkout). One
  // JSON document: an ordered ladder of { key, labelBn, labelEn,
  // thresholdPoisha, discountBps, freeShipping }. Thresholds are
  // LIFETIME DELIVERED spend in poisha needed to reach the group (the
  // first group's threshold is always 0). Invalid/missing documents
  // fall back to the built-in defaults in DEFAULT_PRICING_GROUPS.
  // The settings KEY keeps its legacy name so stored documents and
  // saved admin config keep working.
  "loyalty.tiers.config": {
    category: "general",
    value: "{\"tiers\":[{\"key\":\"REGULAR\",\"labelBn\":\"সাধারণ\",\"labelEn\":\"Regular\",\"thresholdPoisha\":0,\"discountBps\":0,\"freeShipping\":false},{\"key\":\"SILVER\",\"labelBn\":\"সিলভার\",\"labelEn\":\"Silver\",\"thresholdPoisha\":5000000,\"discountBps\":200,\"freeShipping\":false},{\"key\":\"GOLD\",\"labelBn\":\"গোল্ড\",\"labelEn\":\"Gold\",\"thresholdPoisha\":20000000,\"discountBps\":500,\"freeShipping\":true},{\"key\":\"PLATINUM\",\"labelBn\":\"প্লাটিনাম\",\"labelEn\":\"Platinum\",\"thresholdPoisha\":50000000,\"discountBps\":1000,\"freeShipping\":true}]}",
    isPublic: false,
  },
  // Birthday offers (schema wave 2, src/marketing/birthday.ts): a
  // customer whose birthday (MM-DD, Asia/Dhaka) falls within the next
  // window_days days gets a deterministic per-year coupon
  // BDAY-<customerId>-<year> at discount_bps percent off. The unique
  // code IS the dedupe — re-runs never double-issue.
  "loyalty.birthday.window_days": { category: "general", value: "3", isPublic: false },
  "loyalty.birthday.discount_bps": { category: "general", value: "1000", isPublic: false },
  // Marketplace + loyalty programme (foundation 2026-12-11 — resolver
  // src/lib/programme-config.ts, which clamps every value; these
  // defaults MUST stay in sync with PROGRAMME_DEFAULTS there).
  // LIABILITY NOTE: earn_bps 100 = 1% of the merchandise base earned
  // back as points, and one point redeems for 50 poisha — so a
  // ৳1,000 (100000 poisha) order earns 20 points worth ৳10. The 1%
  // earn VALUE is deliberate; do not "fix" it by inflating the point
  // value. credit_basis COLLECTED = commission/points credit only on
  // money actually collected (COD-safe), not on order placement.
  // stacking_policy RESELLER_WINS = an order attributed to both a
  // reseller and an affiliate pays the reseller only. All non-public:
  // storefront surfaces read resolved values through programme APIs,
  // never the raw settings map.
  // Customer tier thresholds (CRM W7, src/loyalty/tier-config.ts):
  // lifetime earned points needed for Silver/Gold/Platinum (Bronze
  // is pinned at 0; ids/labels fixed). Edited on Admin > Settings >
  // Programme. Invalid/non-ascending documents fall back to these
  // defaults as a whole. NOT the pricing-group ladder above
  // (loyalty.tiers.config, spend-based checkout discounts).
  "loyalty.tier_thresholds": {
    category: "general",
    value: "{\"SILVER\":500,\"GOLD\":2000,\"PLATINUM\":5000}",
    isPublic: false,
  },
  "loyalty.earn_bps": { category: "general", value: "100", isPublic: false },
  "loyalty.redeem_poisha_per_point": { category: "general", value: "50", isPublic: false },
  "loyalty.max_redeem_bps": { category: "general", value: "2000", isPublic: false },
  "loyalty.min_redeem_points": { category: "general", value: "20", isPublic: false },
  "loyalty.expiry_days": { category: "general", value: "365", isPublic: false },
  "loyalty.referral_referrer_points": { category: "general", value: "100", isPublic: false },
  "loyalty.referral_referee_points": { category: "general", value: "50", isPublic: false },
  "loyalty.referral_min_order_poisha": { category: "general", value: "50000", isPublic: false },
  "loyalty.referral_monthly_cap": { category: "general", value: "20", isPublic: false },
  "loyalty.referral_hold_days": { category: "general", value: "7", isPublic: false },
  "loyalty.affiliate_default_bps": { category: "general", value: "500", isPublic: false },
  "loyalty.affiliate_window_days": { category: "general", value: "30", isPublic: false },
  "loyalty.affiliate_return_window_days": { category: "general", value: "7", isPublic: false },
  "loyalty.affiliate_min_payout_poisha": { category: "general", value: "50000", isPublic: false },
  "loyalty.credit_basis": { category: "general", value: "COLLECTED", isPublic: false },
  "marketplace.credit_basis": { category: "general", value: "COLLECTED", isPublic: false },
  "marketplace.shipping_mode": { category: "general", value: "PER_VENDOR", isPublic: false },
  "marketplace.vendor_default_commission_bps": { category: "general", value: "1000", isPublic: false },
  "marketplace.kyc_required_for_payout": { category: "general", value: "true", isPublic: false },
  "marketplace.kyc_required_for_listing": { category: "general", value: "false", isPublic: false },
  "programme.stacking_policy": { category: "general", value: "RESELLER_WINS", isPublic: false },
  // Programme notifications (Phase 3, src/jobs/programme-notice.ts):
  // merchant channel toggles for loyalty/referral/affiliate/vendor
  // notices. Default ON; exactly "false" disables the channel.
  // Read by the notice producer on every enqueue — never dead.
  "programme.notifications.sms_enabled": { category: "notification", value: "true", isPublic: false },
  "programme.notifications.email_enabled": { category: "notification", value: "true", isPublic: false },
  // Order-create rules (wave 20, plan 17 batch O2 —
  // src/checkout/order-rules.ts, enforced in the public create route).
  // Every rule defaults OFF / permissive: an unconfigured shop checks
  // out exactly as before. Registered so setSetting() accepts them
  // (the category enum has no orders member; "general" is the fallback
  // for unlisted prefixes, same as the call_center.* keys above).
  // Minimum merchandise subtotal (poisha) for a public order; 0 = off.
  "orders.rules.min_order_poisha": { category: "general", value: "0", isPublic: false },
  // Comma/newline-separated district names where COD is refused
  // (matched case-insensitively against the submitted district).
  "orders.rules.cod_disabled_districts": { category: "general", value: "", isPublic: false },
  // Comma/newline-separated category slugs: an order containing any
  // item from one of these categories cannot be paid COD.
  "orders.rules.cod_disabled_categories": { category: "general", value: "", isPublic: false },
  // COD orders whose grand total exceeds this (poisha) are flagged
  // advance-required in the create response (meta only this wave —
  // collection/enforcement is plan 17 batch O3). 0 = off.
  "orders.rules.advance_required_above_poisha": { category: "general", value: "0", isPublic: false },
  // Percent of the grand total asked as advance when the rule above
  // fires (integer 1-100; invalid stored values fall back to 20).
  "orders.rules.advance_percent": { category: "general", value: "20", isPublic: false },
  // Max pending orders limit (multiple orders block). When enabled, a customer
  // with >= max_pending_orders_count in PENDING status cannot create new orders.
  "orders.rules.max_pending_orders_enabled": { category: "general", value: "false", isPublic: false },
  "orders.rules.max_pending_orders_count": { category: "general", value: "2", isPublic: false },
  // Daily order limit. When enabled, a customer cannot place more than
  // daily_order_limit_count non-cancelled orders in a rolling 24-hour window.
  "orders.rules.daily_order_limit_enabled": { category: "general", value: "false", isPublic: false },
  "orders.rules.daily_order_limit_count": { category: "general", value: "3", isPublic: false },
  // Order cooldown between subsequent orders by same customer (minutes). Default 5 min.
  "orders.rules.order_cooldown_enabled": { category: "general", value: "false", isPublic: false },
  "orders.rules.order_cooldown_minutes": { category: "general", value: "5", isPublic: false },
  // Junk and gibberish address/name filter.
  "orders.rules.junk_filter_enabled": { category: "general", value: "false", isPublic: false },
  // Approval workflows (ADV-27, doc 22 — src/orders/approvals.ts).
  // Master toggle defaults OFF: an unconfigured shop confirms and
  // refunds exactly as before (fail-open by design). When ON, an
  // order whose recorded discount share reaches
  // discount_threshold_bps of its subtotal cannot be confirmed until
  // a manager (orders.edit) approves at /admin/approvals, and a
  // refund above refund_threshold_poisha cannot be SENT until
  // approved. Records persist as a JSON doc under the exact key
  // "orders.approvals" (written directly via the doc store, not via
  // setSetting — same pattern as warehouse.pick_lists).
  // Subscriptions (ADV-18 remainder): the "Subscribe & save" discount
  // applied to subscription-generated orders, in basis points of the
  // item subtotal. Default 0 = NO discount — the storefront must never
  // advertise a saving that is not configured here (the discount is
  // computed server-side in createManualOrder from this value).
  "subscriptions.discount_bps": { category: "general", value: "0", isPublic: false },
  "orders.approvals.enabled": { category: "general", value: "false", isPublic: false },
  "orders.approvals.discount_threshold_bps": { category: "general", value: "3000", isPublic: false },
  "orders.approvals.refund_threshold_poisha": { category: "general", value: "100000", isPublic: false },
  // Stale-unpaid auto-cancel (ADV-1 remainder — src/orders/auto-cancel.ts).
  // Master toggle defaults OFF: auto-cancel is opt-in; an unconfigured
  // shop NEVER auto-cancels. When ON, the worker sweep cancels orders
  // still PENDING + unpaid after orders.auto_cancel.hours.
  "orders.auto_cancel.enabled": { category: "general", value: "false", isPublic: false },
  // Age threshold in hours before a stale PENDING order is eligible
  // (loader clamps 1..2160; invalid stored values fall back to 72).
  "orders.auto_cancel.hours": { category: "general", value: "72", isPublic: false },
  // Delivery slots offered at checkout (doc 17 batch O9-2 —
  // src/checkout/delivery-slots.ts): a JSON array of
  // { id, labelBn, labelEn }. The value below MUST stay in sync with
  // DEFAULT_DELIVERY_SLOTS in that module (it cannot import from
  // there without a cycle). Writable through the generic settings
  // POST like every orders.* key; a dedicated editor UI shipped in
  // wave 28 (doc 18 F2-1) at app/admin/settings/orders
  // (delivery-slots-card.tsx).
  "orders.delivery_slots": {
    category: "general",
    value:
      '[{"id":"morning","labelBn":"সকাল (৯টা – দুপুর ১টা)","labelEn":"Morning (9am – 1pm)"},{"id":"afternoon","labelBn":"দুপুর–বিকেল (১টা – ৬টা)","labelEn":"Afternoon (1pm – 6pm)"},{"id":"evening","labelBn":"সন্ধ্যা (৬টা – রাত ১০টা)","labelEn":"Evening (6pm – 10pm)"}]',
    isPublic: false,
  },
  // Pickup points for click & collect (ADV-19 — src/checkout/
  // pickup-points.ts): a JSON array of { id, name, address, hours }.
  // The default is deliberately an EMPTY list — there are no honest
  // built-in store addresses; the merchant configures real points in
  // Settings > Orders. MUST stay in sync with EMPTY_PICKUP_POINTS_JSON
  // in that module (no import — cycle).
  "stores.pickup_points": {
    category: "general",
    value: "[]",
    isPublic: false,
  },
  // Retail store locations shown on /stores alongside the pickup
  // points (ADV-19 — src/checkout/pickup-points.ts). Same JSON shape;
  // these are display-only (not offered as checkout pickup choices).
  "stores.retail_locations": {
    category: "general",
    value: "[]",
    isPublic: false,
  },
  // Age-restricted categories (ADV-29 — src/catalog/age-restrictions.ts):
  // a JSON document { "restrictions": [{ "slug": "...", "minAge": 18 }] }.
  // Products in a listed category require a customer age ATTESTATION
  // at checkout (a recorded self-declaration — NOT identity or age
  // verification). The category enum has no "catalog" member, so this
  // rides "general" like meta.* / stores.* above. Default = no
  // restrictions. MUST stay in sync with EMPTY_AGE_RESTRICTIONS_JSON
  // in that module (no import — cycle).
  "catalog.age_restricted_categories": {
    category: "general",
    value: "{\"restrictions\":[]}",
    isPublic: false,
  },
  // Outbound connectors (ADV-25 part 2 — src/connectors/*). Slack /
  // Telegram / Google Sheets fan-out on order + stock lifecycle
  // events, hooked once at the automation producer seam. The category
  // enum has no "connectors" member, so these ride "general" (the
  // settingCategoryForKey fallback for unlisted prefixes, exactly
  // like meta.* above). bot_token is a secret by the suffix rule;
  // webhook_url and service_account_json are credentials too and are
  // treated as secrets via EXACT_SECRET_KEYS in isSecretSettingKey()
  // below. ALL credentials default empty = NOT configured: the
  // channel is skipped / reports NOT_CONFIGURED with the missing keys
  // named, never a fake send. events = comma-separated subset of
  // order.created, order.status_changed, payment.succeeded, stock.low.
  "connectors.slack.enabled": { category: "general", value: "false", isPublic: false },
  "connectors.slack.webhook_url": { category: "general", value: "", isPublic: false },
  "connectors.slack.events": { category: "general", value: "order.created,order.status_changed,payment.succeeded,stock.low", isPublic: false },
  "connectors.telegram.enabled": { category: "general", value: "false", isPublic: false },
  "connectors.telegram.bot_token": { category: "general", value: "", isPublic: false },
  "connectors.telegram.chat_id": { category: "general", value: "", isPublic: false },
  // API base override — for self-hosted Bot API servers / proxies and
  // for tests. The token is appended as /bot<token>/sendMessage, so
  // the token never appears in a stored URL.
  "connectors.telegram.api_base": { category: "general", value: "https://api.telegram.org", isPublic: false },
  "connectors.telegram.events": { category: "general", value: "order.created,order.status_changed,payment.succeeded,stock.low", isPublic: false },
  // Google Sheets fires on order.created ONLY (one appended row per
  // order — a spreadsheet is an order log, not a chat channel), so it
  // has no events key.
  "connectors.sheets.enabled": { category: "general", value: "false", isPublic: false },
  "connectors.sheets.service_account_json": { category: "general", value: "", isPublic: false },
  "connectors.sheets.spreadsheet_id": { category: "general", value: "", isPublic: false },
  "connectors.sheets.sheet_name": { category: "general", value: "Orders", isPublic: false },
  // Maintenance mode (ADV-29 — src/privacy/maintenance.ts): ONE JSON
  // document { enabled, message_bn, message_en }. The storefront gate
  // (middleware -> GET /api/v1/public/site-status) reads it through
  // getSetting(); the parser fails SAFE — a corrupt value means
  // maintenance OFF, never a taken-down store. Edited from
  // Admin > Settings > Privacy. Default: disabled.
  "site.maintenance": {
    category: "general",
    value:
      '{"enabled":false,"message_bn":"সাইটটি এখন রক্ষণাবেক্ষণের জন্য সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে কিছুক্ষণ পরে আবার চেষ্টা করুন।","message_en":"The store is temporarily closed for maintenance. Please check back shortly."}',
    isPublic: false,
  },
};

/** Env fallback map: setting key -> env var name. No secret value lives here. */
export const SETTING_ENV_FALLBACK: Record<string, string> = {
  "storage.provider": "STORAGE_PROVIDER",
  "storage.cdn_url": "NEXT_PUBLIC_CDN_URL",
  "email.provider": "EMAIL_PROVIDER",
  "email.from_name": "EMAIL_FROM_NAME",
  "email.from_address": "EMAIL_FROM_ADDRESS",
  "sms.provider": "SMS_PROVIDER",
  "sms.sender_id": "SMS_SENDER_ID",
  // Redis URL: env is the fallback, the (encrypted) DB row is the
  // override — the same direction redis-config.ts applies at boot
  // when it writes the resolved value into process.env.REDIS_URL.
  "general.redis.url": "REDIS_URL",
};

const SECRET_KEY_SUFFIXES = ["api_key", "app_key", "secret", "password", "token", "private_key", "client_secret", "access_key"];

/**
 * Credential keys whose names carry no secret suffix but whose VALUES
 * are credentials (ADV-25): a Slack incoming-webhook URL is a bearer
 * credential by itself, and a Google service-account JSON embeds the
 * account's private key. Both must encrypt at rest and never be
 * returned by a "safe" getter, suffix or not.
 */
const EXACT_SECRET_KEYS = new Set([
  "connectors.slack.webhook_url",
  "connectors.sheets.service_account_json",
  // Upay merchant key (ADV-4): a gateway credential whose field
  // name carries no secret suffix — encrypt it like one anyway.
  "payment.upay.merchant_key",
  // Redis connection URL: the value embeds the Redis password
  // (redis://default:<password>@host), so it is a credential even
  // though the key name carries no secret suffix. It is the override
  // src/lib/redis-config.ts resolves at boot (Settings win over env
  // REDIS_URL). Rows saved before this entry existed may be
  // plaintext — redis-config re-encrypts them on first read.
  "general.redis.url",
]);

export function isSecretSettingKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (EXACT_SECRET_KEYS.has(lower)) return true;
  return SECRET_KEY_SUFFIXES.some((suffix) => lower.endsWith(suffix) || lower.includes(`.${suffix}`));
}

export function isKnownSettingKey(key: string): boolean {
  if (key in SETTING_DEFAULTS) return true;
  // Provider-scoped keys follow a strict pattern: <category>.<provider>.<field>
  // e.g. payment.bkash.enabled, courier.steadfast.enabled, sms.bulksmsbd.api_key
  return /^(storage|email|sms|payment|courier|notification|branding|seo|general)\.[a-z0-9_]+\.[a-z0-9_]+$/.test(key);
}

function settingCategoryForKey(key: string): SettingCategory {
  const prefix = key.split(".")[0] as SettingCategory;
  const allowed: SettingCategory[] = ["general", "storage", "email", "sms", "payment", "courier", "notification", "branding", "seo", "accounting"];
  return allowed.includes(prefix) ? prefix : "general";
}

/* ------------------------------------------------------------------ */
/* Encryption (AES-256-GCM, format: v1:<iv-hex>:<tag-hex>:<cipher-hex>) */
/* ------------------------------------------------------------------ */

function encryptionKey(): Buffer {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (raw === undefined || raw === "") {
    throw new Error("SETTINGS_ENCRYPTION_KEY is not set — refusing to store a secret. Set it in .env.local (64 hex chars).");
  }
  const key = Buffer.from(raw, "hex");
  if (key.length !== 32) throw new Error("SETTINGS_ENCRYPTION_KEY must be 32 bytes (64 hex chars).");
  return key;
}

export function encryptValue(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptValue(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Unsupported encrypted value format.");
  const [, ivHex, tagHex, cipherHex] = parts;
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivHex as string, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex as string, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(cipherHex as string, "hex")), decipher.final()]).toString("utf8");
}

/* ------------------------------------------------------------------ */
/* Cache — in-memory fallback for local dev; Redis in production.     */
/* ------------------------------------------------------------------ */

import { getCachedValue, setCachedValue, invalidateCacheKey } from "./redis";

/* In-process memo in front of the Redis → DB → env → default chain  */
/* in getSetting(): on a warm isolate this turns repeat reads (the   */
/* checkout path alone fans out to ~14 keys) into Map lookups. The   */
/* resolved value is memoised even when it is null (negative result) */
/* so keys with no DB row, no env fallback and no default stop       */
/* paying a Redis GET + DB findUnique on every single call. 30 s    */
/* TTL (wave I1 — was 300 s: a logo/store-name edit on one isolate  */
/* stayed invisible on every OTHER warm isolate for up to 5 min,    */
/* stacking with CDN TTLs into the owner's "change takes forever"   */
/* complaint. 30 s still absorbs request bursts; the Redis layer    */
/* below is invalidated on save, so the re-resolve is one GET)      */
/* bounds staleness for writes that bypass                          */
/* setSetting (direct DB edits); setSetting() clears the entry       */
/* immediately via invalidateSettingCache().                         */
const SETTING_MEMO_TTL_MS = 30_000;
const settingMemo = new Map<string, { value: string | null; at: number }>();

/* Whole-map memo for getPublicSettings() (perf wave, 2026-12-06):    */
/* the public settings route is hit on every storefront page load    */
/* and used to run a full isPublic findMany per request. Same 30 s   */
/* TTL + invalidation discipline as the per-key memo above —         */
/* setSetting() clears it through invalidateSettingCache().          */
let publicSettingsMemo: { value: Record<string, string>; at: number } | null = null;

/* Whole-result memo for getIntegrationStatus() (speed wave S1): the  */
/* status computation fans out over every provider's credential keys, */
/* so its result is memoised per (category, providers) for the same   */
/* 30 s TTL. setSetting() clears it through invalidateSettingCache() */
/* below, so a just-saved credential never reads stale.               */
const integrationStatusMemo = new Map<string, { value: IntegrationStatus[]; at: number }>();

export function invalidateSettingCache(key?: string): void {
  if (key !== undefined) {
    settingMemo.delete(key);
  } else {
    settingMemo.clear();
  }
  publicSettingsMemo = null;
  integrationStatusMemo.clear();
  settingsVersionMemo.clear();
  invalidateCacheKey(key).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Get / set                                                           */
/* ------------------------------------------------------------------ */

/* In-flight dedupe (speed wave S5, same pattern as the session
 * validation dedupe in src/lib/auth.ts): the memo only helps
 * sequential reads, so simultaneous first reads of one key (admin
 * layout locale + workflow-stages config + … landing on one warm
 * instance in the same tick) each used to run the whole Redis → DB
 * chain in parallel. Concurrent callers now share one resolution;
 * the entry is dropped on settle, a rejection is never memoised
 * (resolveSetting's result is memoised only after it resolves,
 * exactly as before), and setSetting()'s invalidation is
 * untouched. */
const settingInFlight = new Map<string, Promise<string | null>>();

export async function getSetting(key: string): Promise<string | null> {
  const memoised = settingMemo.get(key);
  if (memoised !== undefined && Date.now() - memoised.at < SETTING_MEMO_TTL_MS) {
    return memoised.value;
  }
  const inFlight = settingInFlight.get(key);
  if (inFlight !== undefined) return inFlight;
  const promise = (async (): Promise<string | null> => {
    const value = await resolveSetting(key);
    settingMemo.set(key, { value, at: Date.now() });
    return value;
  })();
  settingInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (settingInFlight.get(key) === promise) settingInFlight.delete(key);
  }
}

/** The uncached resolution chain behind getSetting's in-process memo. */
async function resolveSetting(key: string): Promise<string | null> {
  // Secret keys NEVER use the shared Redis cache in either direction
  // (audit F1a, 2026-12-07): the decrypted plaintext used to be written
  // to a predictable Redis key for 300s — readable by anyone with Redis
  // access, no SETTINGS_ENCRYPTION_KEY needed — and a stale plaintext
  // entry written before this guard must never be served either. The
  // in-process memo in getSetting() still applies; only the shared
  // cache is bypassed. Non-secret settings keep the cache as before.
  const secret = isSecretSettingKey(key);
  if (!secret) {
    const cached = await getCachedValue(key);
    if (cached !== null) return cached;
  }
  let row = null;
  try {
    row = await prisma.setting.findUnique({ where: { key } });
  } catch {
    row = null;
  }
  if (row !== null) {
    const value = row.valueEncrypted ? decryptValue(row.value) : row.value;
    if (!secret && !row.valueEncrypted) await setCachedValue(key, value);
    return value;
  }
  const envName = SETTING_ENV_FALLBACK[key];
  if (envName !== undefined) {
    const envValue = process.env[envName];
    if (envValue !== undefined && envValue !== "") return envValue;
  }
  return SETTING_DEFAULTS[key]?.value ?? null;
}

export async function setSetting(input: {
  key: string;
  value: string;
  actorId: string;
  reason?: string;
  isPublic?: boolean;
}): Promise<void> {
  if (!isKnownSettingKey(input.key)) throw new Error(`Unknown setting key: ${input.key}`);
  // CRM W7: the customer-tier threshold document is validated at
  // the write seam (every caller — settings API, pilot, future
  // surfaces) so a non-ascending ladder can never be stored; the
  // reader's whole-document fallback then only covers hand-edited
  // DB rows.
  if (input.key === TIER_THRESHOLDS_SETTING_KEY) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(input.value);
    } catch {
      parsed = null;
    }
    const validated = validateTierThresholds(parsed);
    if (!validated.ok) {
      throw new Error(`Invalid tier thresholds: ${validated.errors.join("; ")}`);
    }
  }
  const secret = isSecretSettingKey(input.key);
  const storedValue = secret ? encryptValue(input.value) : input.value;
  const previous = await prisma.setting.findUnique({ where: { key: input.key } });
  await prisma.setting.upsert({
    where: { key: input.key },
    create: {
      key: input.key,
      value: storedValue,
      valueEncrypted: secret,
      isPublic: input.isPublic ?? SETTING_DEFAULTS[input.key]?.isPublic ?? false,
      category: settingCategoryForKey(input.key),
      updatedById: input.actorId,
    },
    update: {
      value: storedValue,
      valueEncrypted: secret,
      // An explicitly passed isPublic is honoured on update too
      // (identity core slice): the Business Identity card saves
      // general.store_bin with isPublic=false, and a row created
      // earlier must not stay public just because it pre-exists.
      // Omitted = leave the stored flag untouched, as before.
      ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
      updatedById: input.actorId,
    },
  });
  invalidateSettingCache(input.key);
  // Speed wave S3: the tracking resolver (src/tracking/resolve.ts)
  // memoises the ASSEMBLED config for 5 min on top of this service's
  // per-key memo, so a tracking-key write must drop that memo too or
  // a just-saved pixel/token would keep resolving stale in-process
  // for up to the TTL. The resolver imports this module, so it is
  // reached through a dynamic import (the customer-auth cycle
  // precedent) instead of a static one.
  if ((Object.values(TRACKING_SETTING_KEYS) as string[]).includes(input.key)) {
    const { invalidateTrackingConfigCache } = await import("../tracking/resolve");
    invalidateTrackingConfigCache();
  }
  // Redis URL: the resolver (src/lib/redis-config.ts) memoises the
  // effective URL and mirrors it into process.env.REDIS_URL at boot,
  // so a dashboard save must re-resolve + re-apply in this process or
  // the just-saved URL would not take effect until a restart. It is
  // reached through a dynamic import — the same precedent as the
  // tracking resolver above — so the boot-only resolver stays out of
  // this module's static graph. Best-effort: a failed refresh never
  // fails the save itself; the value converges on next boot.
  if (input.key === "general.redis.url") {
    try {
      const { refreshRedisUrlFromSettings } = await import("./redis-config");
      await refreshRedisUrlFromSettings();
    } catch {
      // Boot-time resolution will pick the saved value up instead.
    }
  }
  await writeAudit({
    actorId: input.actorId,
    action: "settings.update",
    entityType: "Setting",
    entityId: input.key,
    // Never put a credential in an audit record — only that it changed.
    beforeJson: previous ? { key: input.key, valueEncrypted: previous.valueEncrypted, changed: true } : null,
    afterJson: { key: input.key, valueEncrypted: secret, changed: true },
    reason: input.reason,
  });
}

/** Public (non-secret) settings only — safe for admin list / client use. */
export async function getPublicSettings(): Promise<Record<string, string>> {
  // Perf wave (2026-12-06): served from the 30 s in-process memo on a
  // warm isolate (see publicSettingsMemo above); the map is returned
  // untrimmed apart from the secret exclusion below — consumers read
  // keys this layer does not know about. The memo is a copy-on-read
  // snapshot: callers must not mutate the returned record (none do —
  // they read keys).
  if (publicSettingsMemo && Date.now() - publicSettingsMemo.at < SETTING_MEMO_TTL_MS) {
    return publicSettingsMemo.value;
  }
  const rows = await prisma.setting.findMany({ where: { isPublic: true } });
  const out: Record<string, string> = {};
  for (const row of rows) {
    // RBAC audit M-2 (defence in depth at the read path): never serve
    // a secret-classified key from the public map, even when the row
    // is plaintext AND flagged isPublic — legacy pre-encryption rows,
    // direct prisma.setting writers outside setSetting, or a future
    // secret key could otherwise leak verbatim to anonymous callers.
    // Same re-check the sibling getIntegrationPlainValues applies.
    if (row.valueEncrypted || isSecretSettingKey(row.key)) continue;
    out[row.key] = row.value;
  }
  for (const [key, def] of Object.entries(SETTING_DEFAULTS)) {
    if (def.isPublic && !isSecretSettingKey(key) && !(key in out)) out[key] = def.value;
  }
  publicSettingsMemo = { value: out, at: Date.now() };
  return out;
}

/* Settings-row version for branding asset URLs (wave I1): the      */
/* newest updatedAt across the given keys, as a short base36 stamp.  */
/* Render sites append it as ?v= (src/identity/asset-url.ts) so a    */
/* logo replaced at the same URL busts browser/CDN caches on the     */
/* next paint. Memoised on the same 30 s TTL + invalidation as the   */
/* value memos — the saving isolate re-reads immediately, other      */
/* isolates converge within the TTL. Fail-soft: "" = no version.     */
const settingsVersionMemo = new Map<string, { value: string; at: number }>();

export async function getSettingsVersion(keys: readonly string[]): Promise<string> {
  const memoKey = keys.join(",");
  const memoised = settingsVersionMemo.get(memoKey);
  if (memoised !== undefined && Date.now() - memoised.at < SETTING_MEMO_TTL_MS) {
    return memoised.value;
  }
  let value = "";
  try {
    const rows = await prisma.setting.findMany({
      where: { key: { in: [...keys] } },
      select: { updatedAt: true },
    });
    const newest = rows.reduce((max, row) => Math.max(max, row.updatedAt.getTime()), 0);
    if (newest > 0) value = Math.floor(newest / 1000).toString(36);
  } catch {
    value = "";
  }
  settingsVersionMemo.set(memoKey, { value, at: Date.now() });
  return value;
}

export interface IntegrationStatus {
  provider: string;
  enabled: boolean;
  configured: boolean; // a credential row exists — never the credential itself
}

/**
 * Credential key suffixes probed for a provider's `configured` flag —
 * presence only, never the value. The list carries the generic shapes
 * plus the provider-specific ones the generic list used to miss:
 * without access_token / client_secret a fully-configured RedX or
 * Pathao read as "not configured" on every badge, and without
 * store_password / merchant_private_key / app_secret the same
 * happened to SSLCommerz / Nagad / bKash (ADV-4 resolvers).
 */
const INTEGRATION_CREDENTIAL_SUFFIXES = [
  "api_key",
  "api_token",
  "secret",
  "password",
  "token",
  "access_token",
  "client_secret",
  "secret_key",
  "api_secret",
  "store_password",
  "merchant_private_key",
  "app_secret",
  // Wave H1: storage R2/S3 credentials — without these the storage
  // provider never showed "configured" even with both keys saved.
  "access_key_id",
  "secret_access_key",
  "access_key",
] as const;

/** Admin list view: per-provider enabled/configured flags, secrets redacted. */
export async function getIntegrationStatus(
  category: "payment" | "courier" | "sms" | "email" | "storage",
  providers: readonly string[],
): Promise<IntegrationStatus[]> {
  // Speed wave S1: the whole computation is memoised for 30 s (see
  // integrationStatusMemo above); setSetting() invalidates it, so
  // this never serves a stale status after a save.
  const memoKey = `${category}:${providers.join(",")}`;
  const memoised = integrationStatusMemo.get(memoKey);
  if (memoised !== undefined && Date.now() - memoised.at < SETTING_MEMO_TTL_MS) {
    return memoised.value;
  }
  const value = await computeIntegrationStatus(category, providers);
  integrationStatusMemo.set(memoKey, { value, at: Date.now() });
  return value;
}

async function computeIntegrationStatus(
  category: "payment" | "courier" | "sms" | "email" | "storage",
  providers: readonly string[],
): Promise<IntegrationStatus[]> {
  // ONE batched query for every credential key of every provider in
  // the call (the old shape ran up to 12 sequential findUnique probes
  // per provider — ~264 queries for the settings landing page). The
  // probe semantics are unchanged: a provider is `configured` when
  // any of its credential rows exists with a non-empty stored value.
  const credentialKeys = providers.flatMap((provider) =>
    INTEGRATION_CREDENTIAL_SUFFIXES.map((suffix) => `${category}.${provider}.${suffix}`),
  );
  const [rows, enabledFlags] = await Promise.all([
    credentialKeys.length > 0
      ? prisma.setting.findMany({
          where: { key: { in: credentialKeys } },
          select: { key: true, value: true },
        })
      : Promise.resolve([] as { key: string; value: string }[]),
    // `enabled` still resolves through getSetting (DB -> env ->
    // default, memoised) exactly as before — just in parallel.
    Promise.all(providers.map((provider) => getSetting(`${category}.${provider}.enabled`))),
  ]);
  const present = new Set(rows.filter((row) => row.value !== "").map((row) => row.key));
  return providers.map((provider, i) => ({
    provider,
    enabled: enabledFlags[i] === "true",
    configured: INTEGRATION_CREDENTIAL_SUFFIXES.some((suffix) =>
      present.has(`${category}.${provider}.${suffix}`),
    ),
  }));
}

/**
 * Admin settings payload ONLY: the NON-secret values of one provider
 * (enabled, client_id, username, store_id, user_id, mode, ...), keyed
 * by full setting key. Secret-suffixed and encrypted rows are excluded
 * by construction, so a settings form can prefill its plain fields
 * without ever receiving a credential. (getPublicSettings cannot serve
 * this: provider rows are saved isPublic=false and stay out of it.)
 */
export async function getIntegrationPlainValues(
  category: "payment" | "courier" | "sms" | "email" | "storage",
  providers: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const provider of providers) {
    const prefix = `${category}.${provider}.`;
    const rows = await prisma.setting.findMany({ where: { key: { startsWith: prefix } } });
    for (const row of rows) {
      if (row.valueEncrypted || isSecretSettingKey(row.key)) continue;
      out[row.key] = row.value;
    }
  }
  return out;
}

/**
 * Server-side adapter use ONLY. Returns credential values for one provider.
 * Callers must never return this object from an API route.
 */
export async function getIntegrationConfigWithSecrets(
  category: "payment" | "courier" | "sms" | "email" | "storage",
  provider: string,
): Promise<Record<string, string>> {
  const prefix = `${category}.${provider}.`;
  const rows = await prisma.setting.findMany({ where: { key: { startsWith: prefix } } });
  const out: Record<string, string> = {};
  for (const row of rows) {
    out[row.key.slice(prefix.length)] = row.valueEncrypted ? decryptValue(row.value) : row.value;
  }
  return out;
}
