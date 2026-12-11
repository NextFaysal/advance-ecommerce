"use client";

/**
 * Programme settings form — Admin > Settings > Programme.
 *
 * Edits the 21 Phase-1 programme keys (src/lib/programme-config.ts)
 * through the standard Settings API (POST /api/v1/admin/settings
 * { key, value, reason } — settings.edit + audited settings.update
 * row per key). Only CHANGED keys are posted, sequentially; a partial
 * failure is reported honestly with the failed keys named, and the
 * baseline advances only for keys that actually saved, so a retry
 * re-posts exactly what is still unsaved.
 *
 * Human units in the inputs, stored units on the wire: percent fields
 * type % and store integer basis points, taka fields type taka and
 * store integer poisha — both via exact decimal-string math (max 2
 * decimal places, never float multiplication). Ranges mirror the
 * resolver clamps in parseProgrammeConfig exactly; out-of-range input
 * is rejected here instead of being silently clamped on read.
 *
 * NOTE: programme-config.ts is imported type-only — its value exports
 * pull in the server-only settings store (node:crypto + Prisma).
 */
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "../../../../src/admin/api-error";
import type { ProgrammeConfig } from "@/lib/programme-config";
import {
  EDITABLE_TIER_IDS,
  TIER_THRESHOLDS_SETTING_KEY,
  serializeTierThresholds,
  validateTierThresholds,
  type TierThresholds,
} from "@/loyalty/tier-config";
import { SETTINGS_STRINGS } from "../strings";
import { PROGRAMME_STRINGS, type ProgrammeStrings } from "./strings";

export interface ProgrammeFlagState {
  key: string;
  enabled: boolean;
}

/* ------------------------------------------------------------------ */
/* Field specs — ranges mirror parseProgrammeConfig clamps exactly.   */
/* ------------------------------------------------------------------ */

type NumKind = "percent" | "taka" | "poisha" | "int";
type SectionId = "loyalty" | "referral" | "affiliate" | "marketplace";

interface NumField {
  key: string;
  section: SectionId;
  kind: NumKind;
  /** Stored-unit bounds (bps / poisha / raw int), as in the resolver. */
  min: number;
  max: number;
  labelKey: keyof ProgrammeStrings;
  hintKey: keyof ProgrammeStrings;
  unitKey: keyof ProgrammeStrings;
  get: (c: ProgrammeConfig) => number;
}

const NUM_FIELDS: NumField[] = [
  { key: "loyalty.earn_bps", section: "loyalty", kind: "percent", min: 0, max: 5000, labelKey: "earnLabel", hintKey: "earnHint", unitKey: "unitPercent", get: (c) => c.loyalty.earnBps },
  { key: "loyalty.redeem_poisha_per_point", section: "loyalty", kind: "poisha", min: 1, max: 10000, labelKey: "redeemValueLabel", hintKey: "redeemValueHint", unitKey: "unitPoisha", get: (c) => c.loyalty.redeemPoishaPerPoint },
  { key: "loyalty.max_redeem_bps", section: "loyalty", kind: "percent", min: 0, max: 10000, labelKey: "maxRedeemLabel", hintKey: "maxRedeemHint", unitKey: "unitPercent", get: (c) => c.loyalty.maxRedeemBps },
  { key: "loyalty.min_redeem_points", section: "loyalty", kind: "int", min: 0, max: 100000, labelKey: "minRedeemLabel", hintKey: "minRedeemHint", unitKey: "unitPoints", get: (c) => c.loyalty.minRedeemPoints },
  { key: "loyalty.expiry_days", section: "loyalty", kind: "int", min: 0, max: 3650, labelKey: "expiryLabel", hintKey: "expiryHint", unitKey: "unitDays", get: (c) => c.loyalty.expiryDays },
  { key: "loyalty.referral_referrer_points", section: "referral", kind: "int", min: 0, max: 100000, labelKey: "referrerLabel", hintKey: "referrerHint", unitKey: "unitPoints", get: (c) => c.referral.referrerPoints },
  { key: "loyalty.referral_referee_points", section: "referral", kind: "int", min: 0, max: 100000, labelKey: "refereeLabel", hintKey: "refereeHint", unitKey: "unitPoints", get: (c) => c.referral.refereePoints },
  { key: "loyalty.referral_min_order_poisha", section: "referral", kind: "taka", min: 0, max: 100000000, labelKey: "referralMinLabel", hintKey: "referralMinHint", unitKey: "unitTaka", get: (c) => c.referral.minOrderPoisha },
  { key: "loyalty.referral_monthly_cap", section: "referral", kind: "int", min: 0, max: 10000, labelKey: "referralCapLabel", hintKey: "referralCapHint", unitKey: "unitCount", get: (c) => c.referral.monthlyCap },
  { key: "loyalty.referral_hold_days", section: "referral", kind: "int", min: 0, max: 365, labelKey: "referralHoldLabel", hintKey: "referralHoldHint", unitKey: "unitDays", get: (c) => c.referral.holdDays },
  { key: "loyalty.affiliate_default_bps", section: "affiliate", kind: "percent", min: 0, max: 10000, labelKey: "affiliateDefaultLabel", hintKey: "affiliateDefaultHint", unitKey: "unitPercent", get: (c) => c.affiliate.defaultBps },
  { key: "loyalty.affiliate_window_days", section: "affiliate", kind: "int", min: 1, max: 365, labelKey: "affiliateWindowLabel", hintKey: "affiliateWindowHint", unitKey: "unitDays", get: (c) => c.affiliate.windowDays },
  { key: "loyalty.affiliate_return_window_days", section: "affiliate", kind: "int", min: 0, max: 365, labelKey: "affiliateReturnLabel", hintKey: "affiliateReturnHint", unitKey: "unitDays", get: (c) => c.affiliate.returnWindowDays },
  { key: "loyalty.affiliate_min_payout_poisha", section: "affiliate", kind: "taka", min: 0, max: 100000000, labelKey: "affiliateMinPayoutLabel", hintKey: "affiliateMinPayoutHint", unitKey: "unitTaka", get: (c) => c.affiliate.minPayoutPoisha },
  { key: "marketplace.vendor_default_commission_bps", section: "marketplace", kind: "percent", min: 0, max: 10000, labelKey: "vendorCommissionLabel", hintKey: "vendorCommissionHint", unitKey: "unitPercent", get: (c) => c.marketplace.vendorDefaultCommissionBps },
];

/** Stored-unit value -> human input text (exact, no float artifacts). */
function toHuman(kind: NumKind, stored: number): string {
  if (kind === "percent" || kind === "taka") {
    const whole = Math.floor(stored / 100);
    const frac = stored % 100;
    if (frac === 0) return String(whole);
    return `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
  }
  return String(stored);
}

/** Human input text -> stored units, or null when unparsable. */
function toStored(kind: NumKind, input: string): number | null {
  const trimmed = input.trim();
  if (kind === "percent" || kind === "taka") {
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
    if (!match) return null;
    return Number(match[1]) * 100 + (match[2] ? Number(match[2].padEnd(2, "0")) : 0);
  }
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** Baseline: every one of the 21 keys as its stored string value. */
function baselineFrom(
  config: ProgrammeConfig,
  notifications: { sms: boolean; email: boolean },
  tierThresholds: TierThresholds,
): Record<string, string> {
  const base: Record<string, string> = {};
  for (const f of NUM_FIELDS) base[f.key] = String(f.get(config));
  base["loyalty.credit_basis"] = config.loyalty.creditBasis;
  base["marketplace.credit_basis"] = config.marketplace.creditBasis;
  base["marketplace.shipping_mode"] = config.marketplace.shippingMode;
  base["marketplace.kyc_required_for_payout"] = String(config.marketplace.kycRequiredForPayout);
  base["marketplace.kyc_required_for_listing"] = String(config.marketplace.kycRequiredForListing);
  base["programme.stacking_policy"] = config.stackingPolicy;
  base["programme.notifications.sms_enabled"] = String(notifications.sms);
  base["programme.notifications.email_enabled"] = String(notifications.email);
  base[TIER_THRESHOLDS_SETTING_KEY] = serializeTierThresholds(tierThresholds);
  return base;
}

/* ------------------------------------------------------------------ */
/* Small building blocks                                              */
/* ------------------------------------------------------------------ */

function Section({ icon, title, desc, children }: { icon: IconName; title: string; desc: string; children?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-brand-600 h-1.5 w-full" aria-hidden="true" />
      <div className="p-5">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="bg-brand-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-brand-ink shadow-md">
            <Icon name={icon} size={20} />
          </span>
          <h2 className="font-display text-base font-semibold text-text-main">{title}</h2>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-text-muted">{desc}</p>
        {children && <div className="mt-4 space-y-4">{children}</div>}
      </div>
    </section>
  );
}

interface RadioOption {
  value: string;
  label: string;
  hint: string;
}

function RadioGroup({ legend, hideLegend, name, value, options, disabled, onChange }: {
  legend: string;
  hideLegend?: boolean;
  name: string;
  value: string;
  options: RadioOption[];
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <fieldset>
      <legend className={hideLegend ? "sr-only" : "text-sm font-medium text-text-main"}>{legend}</legend>
      <div className="mt-2 space-y-2">
        {options.map((opt) => (
          <label
            key={opt.value}
            className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition motion-fast ${
              value === opt.value ? "border-brand-500 bg-brand-soft" : "border-border bg-card hover:border-brand-300"
            } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
          >
            <input
              type="radio"
              name={name}
              value={opt.value}
              checked={value === opt.value}
              disabled={disabled}
              onChange={() => onChange(opt.value)}
              className="mt-1 h-4 w-4 shrink-0 accent-brand-600"
            />
            <span>
              <span className="block text-sm font-medium text-text-main">{opt.label}</span>
              <span className="mt-0.5 block text-sm leading-relaxed text-text-muted">{opt.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ToggleRow({ label, hint, checked, disabled, onText, offText, onChange }: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onText: string;
  offText: string;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition motion-fast ${
        checked ? "border-brand-500 bg-brand-soft" : "border-border bg-card hover:border-brand-300"
      } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 shrink-0 accent-brand-600"
      />
      <span>
        <span className="block text-sm font-medium text-text-main">
          {label}{" "}
          <span className={`ml-1 rounded-full px-2 py-0.5 text-xs font-semibold ${checked ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" : "bg-surface-2 text-text-muted"}`}>
            {checked ? onText : offText}
          </span>
        </span>
        <span className="mt-0.5 block text-sm leading-relaxed text-text-muted">{hint}</span>
      </span>
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Main form                                                          */
/* ------------------------------------------------------------------ */

export function ProgrammeForm({ initial, flags, dbReady, notifications, tierThresholds }: {
  initial: ProgrammeConfig;
  flags: ProgrammeFlagState[];
  dbReady: boolean;
  notifications: { sms: boolean; email: boolean };
  /** CRM W7: effective customer-tier thresholds (loaded ladder). */
  tierThresholds: TierThresholds;
}) {
  const { locale } = useLocale();
  const s = pick(locale, PROGRAMME_STRINGS);
  const shared = pick(locale, SETTINGS_STRINGS);

  const [baseline, setBaseline] = useState<Record<string, string>>(() => baselineFrom(initial, notifications, tierThresholds));
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const d: Record<string, string> = {};
    for (const f of NUM_FIELDS) d[f.key] = toHuman(f.kind, f.get(initial));
    return d;
  });
  const [enums, setEnums] = useState<Record<string, string>>(() => ({
    "loyalty.credit_basis": initial.loyalty.creditBasis,
    "marketplace.credit_basis": initial.marketplace.creditBasis,
    "marketplace.shipping_mode": initial.marketplace.shippingMode,
    "programme.stacking_policy": initial.stackingPolicy,
  }));
  const [bools, setBools] = useState<Record<string, boolean>>(() => ({
    "marketplace.kyc_required_for_payout": initial.marketplace.kycRequiredForPayout,
    "marketplace.kyc_required_for_listing": initial.marketplace.kycRequiredForListing,
    "programme.notifications.sms_enabled": notifications.sms,
    "programme.notifications.email_enabled": notifications.email,
  }));
  const [tierDraft, setTierDraft] = useState<Record<string, string>>(() => ({
    SILVER: String(tierThresholds.SILVER),
    GOLD: String(tierThresholds.GOLD),
    PLATINUM: String(tierThresholds.PLATINUM),
  }));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);

  /** Current stored-string value per key; null = invalid numeric input. */
  const current = useMemo(() => {
    const cur: Record<string, string | null> = {};
    for (const f of NUM_FIELDS) {
      const stored = toStored(f.kind, draft[f.key] ?? "");
      cur[f.key] = stored === null || stored < f.min || stored > f.max ? null : String(stored);
    }
    for (const [k, v] of Object.entries(enums)) cur[k] = v;
    for (const [k, v] of Object.entries(bools)) cur[k] = String(v);
    // CRM W7 tier thresholds: one JSON document, validated with the
    // exact server rules (strictly ascending) — invalid = null,
    // which blocks save below instead of storing a broken ladder.
    const tierCandidate: Record<string, number> = {};
    for (const id of EDITABLE_TIER_IDS) {
      const text = (tierDraft[id] ?? "").trim();
      tierCandidate[id] = /^\d+$/.test(text) ? Number(text) : Number.NaN;
    }
    const tierValidated = validateTierThresholds(tierCandidate);
    cur[TIER_THRESHOLDS_SETTING_KEY] = tierValidated.ok
      ? serializeTierThresholds(tierValidated.thresholds)
      : null;
    return cur;
  }, [draft, enums, bools, tierDraft]);

  const invalidFields = NUM_FIELDS.filter((f) => current[f.key] === null);
  const changedKeys = Object.keys(baseline).filter(
    (k) => current[k] !== null && current[k] !== baseline[k],
  );

  function fieldError(f: NumField): string | null {
    if (current[f.key] !== null) return null;
    const parsed = toStored(f.kind, draft[f.key] ?? "");
    if (parsed === null) return interpolate(s.numberError, { label: s[f.labelKey] });
    return interpolate(s.rangeError, {
      label: s[f.labelKey],
      min: `${toHuman(f.kind, f.min)} ${s[f.unitKey]}`,
      max: `${toHuman(f.kind, f.max)} ${s[f.unitKey]}`,
    });
  }

  // Live liability preview from the draft earn rate + point value.
  const earnBps = toStored("percent", draft["loyalty.earn_bps"] ?? "");
  const redeemPoisha = toStored("poisha", draft["loyalty.redeem_poisha_per_point"] ?? "");
  const liability =
    earnBps !== null && redeemPoisha !== null && redeemPoisha > 0
      ? {
          points: Math.round(((100000 * earnBps) / 10000 / redeemPoisha) * 10) / 10,
          value: toHuman("taka", Math.round((100000 * earnBps) / 10000)),
          pct: toHuman("percent", earnBps),
          warn: earnBps > 200,
        }
      : null;

  async function handleSave() {
    setStatus("");
    if (invalidFields.length > 0) {
      setStatusOk(false);
      setStatus(fieldError(invalidFields[0] as NumField) ?? "");
      return;
    }
    if (current[TIER_THRESHOLDS_SETTING_KEY] === null) {
      setStatusOk(false);
      setStatus(s.tierError);
      return;
    }
    if (changedKeys.length === 0) {
      setStatusOk(false);
      setStatus(s.noChange);
      return;
    }
    if (reason.trim() === "") {
      setStatusOk(false);
      setStatus(shared.reasonRequired);
      return;
    }
    setSaving(true);
    const saved: string[] = [];
    const failed: string[] = [];
    let firstError = "";
    try {
      for (const key of changedKeys) {
        const res = await fetch("/api/v1/admin/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, value: current[key], reason: reason.trim() }),
        });
        if (res.ok) {
          saved.push(key);
        } else {
          const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          failed.push(key);
          if (!firstError) {
            firstError = interpolate(s.saveFailedKey, {
              key,
              msg: apiErrorText(data.error, locale, interpolate(shared.saveFailedDot, { status: res.status })),
            });
          }
        }
      }
    } catch {
      setStatusOk(false);
      setStatus(s.networkError);
      if (saved.length > 0) {
        setBaseline((prev) => {
          const next = { ...prev };
          for (const k of saved) next[k] = current[k] as string;
          return next;
        });
      }
      setSaving(false);
      return;
    }
    if (saved.length > 0) {
      setBaseline((prev) => {
        const next = { ...prev };
        for (const k of saved) next[k] = current[k] as string;
        return next;
      });
    }
    if (failed.length === 0) {
      setStatusOk(true);
      setStatus(interpolate(s.savedAll, { count: saved.length }));
      setReason("");
    } else {
      setStatusOk(false);
      setStatus(
        `${interpolate(s.savedPartial, { saved: saved.length, failed: failed.length, keys: failed.join(", ") })} ${firstError}`,
      );
    }
    setSaving(false);
  }

  function renderNumFields(section: SectionId) {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        {NUM_FIELDS.filter((f) => f.section === section).map((f) => {
          const error = fieldError(f);
          const changed = current[f.key] !== null && current[f.key] !== baseline[f.key];
          return (
            <label key={f.key} className="block">
              <span className="text-sm font-medium text-text-main">
                {s[f.labelKey]}
                {changed && <span aria-hidden="true" className="ml-1.5 inline-block h-2 w-2 rounded-full bg-amber-500 align-middle" />}
              </span>
              <span className="mt-1 flex items-center gap-1.5">
                <input
                  type="text"
                  inputMode="decimal"
                  value={draft[f.key] ?? ""}
                  disabled={saving}
                  aria-invalid={error !== null}
                  onChange={(e) => setDraft((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  className={`min-h-[44px] w-36 rounded-lg border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:ring-[3px] ${
                    error ? "border-rose-400 focus:border-rose-500 focus:ring-rose-100" : "border-border focus:border-brand-500 focus:ring-brand-100"
                  }`}
                />
                <span className="text-sm text-text-muted">{s[f.unitKey]}</span>
              </span>
              <span className="mt-1 block text-sm leading-relaxed text-text-muted">{s[f.hintKey]}</span>
              {error && <span className="mt-1 block text-sm font-medium text-rose-600 dark:text-rose-400">{error}</span>}
              <span className="mt-0.5 block font-mono text-xs text-text-muted">{f.key}</span>
            </label>
          );
        })}
      </div>
    );
  }

  const creditOptions: RadioOption[] = [
    { value: "COLLECTED", label: s.creditCollected, hint: s.creditCollectedHint },
    { value: "DELIVERED", label: s.creditDelivered, hint: s.creditDeliveredHint },
  ];

  const flagLabels: Record<string, string> = {
    "module.loyalty": s.flagLoyalty,
    "module.multi_vendor": s.flagMultiVendor,
    "module.vendor_portal": s.flagVendorPortal,
  };

  return (
    <div className="space-y-6">
      {!dbReady && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200">
          <Icon name="alert" size={17} />
          <p className="leading-relaxed">{s.dbWarning}</p>
        </div>
      )}

      <Section icon="sparkles" title={s.flagsTitle} desc={s.flagsBody}>
        <ul className="space-y-2">
          {flags.map((flag) => (
            <li key={flag.key} className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border bg-surface-2 px-4 py-2.5">
              <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${flag.enabled ? "bg-emerald-500" : "bg-slate-400"}`} />
              <span className="text-sm font-medium text-text-main">{flagLabels[flag.key] ?? flag.key}</span>
              <code className="font-mono text-xs text-text-muted">{flag.key}</code>
              <span className={`ml-auto rounded-full px-2.5 py-0.5 text-xs font-semibold ${flag.enabled ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" : "bg-card text-text-muted ring-1 ring-inset ring-border"}`}>
                {flag.enabled ? s.flagOn : s.flagOff}
              </span>
            </li>
          ))}
        </ul>
        <Link href="/admin/feature-flags" className="inline-flex min-h-[44px] items-center rounded-md border border-border bg-card px-4 text-sm font-medium text-text-main transition motion-fast hover:border-brand-300">
          {s.flagsLink}
        </Link>
      </Section>

      <Section icon="info" title={s.defaultsTitle} desc={s.defaultsBody} />

      <Section icon="star" title={s.loyaltyTitle} desc={s.loyaltyDesc}>
        {renderNumFields("loyalty")}
        {liability && (
          <div className={`rounded-xl border px-4 py-3.5 text-sm leading-relaxed ${liability.warn ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200" : "border-border bg-surface-2 text-text-muted"}`}>
            <p className="font-semibold text-text-main">{s.liabilityTitle}</p>
            <p className="mt-1">{interpolate(s.liabilityBody, { points: liability.points, value: liability.value, pct: liability.pct })}</p>
            {liability.warn && <p className="mt-1 font-medium">{s.liabilityWarn}</p>}
          </div>
        )}
        <div>
          <p className="text-sm font-semibold text-text-main">{s.tierTitle}</p>
          <p className="mt-1 text-sm leading-relaxed text-text-muted">{s.tierDesc}</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            {EDITABLE_TIER_IDS.map((id) => (
              <label key={id} className="block">
                <span className="text-sm font-medium text-text-main">
                  {id === "SILVER" ? s.tierSilverLabel : id === "GOLD" ? s.tierGoldLabel : s.tierPlatinumLabel}
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={tierDraft[id] ?? ""}
                  disabled={saving}
                  aria-invalid={current[TIER_THRESHOLDS_SETTING_KEY] === null}
                  onChange={(e) => setTierDraft((prev) => ({ ...prev, [id]: e.target.value }))}
                  className="mt-1 block min-h-[44px] w-full rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:border-brand-500 focus:ring-[3px] focus:ring-brand-100"
                />
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-sm leading-relaxed text-text-muted">{s.tierHint}</p>
          {current[TIER_THRESHOLDS_SETTING_KEY] === null && (
            <p className="mt-1 text-sm font-medium text-rose-600 dark:text-rose-400">{s.tierError}</p>
          )}
          <p className="mt-0.5 font-mono text-xs text-text-muted">{TIER_THRESHOLDS_SETTING_KEY}</p>
        </div>
        <RadioGroup
          legend={s.creditBasisLabel}
          name="loyalty-credit-basis"
          value={enums["loyalty.credit_basis"] ?? "COLLECTED"}
          options={creditOptions}
          disabled={saving}
          onChange={(v) => setEnums((prev) => ({ ...prev, "loyalty.credit_basis": v }))}
        />
      </Section>

      <Section icon="users" title={s.referralTitle} desc={s.referralDesc}>
        {renderNumFields("referral")}
      </Section>

      <Section icon="trend-up" title={s.affiliateTitle} desc={s.affiliateDesc}>
        {renderNumFields("affiliate")}
      </Section>

      <Section icon="store" title={s.marketplaceTitle} desc={s.marketplaceDesc}>
        {renderNumFields("marketplace")}
        <RadioGroup
          legend={s.shippingModeLabel}
          name="marketplace-shipping-mode"
          value={enums["marketplace.shipping_mode"] ?? "PER_VENDOR"}
          options={[
            { value: "PER_VENDOR", label: s.shippingPerVendor, hint: s.shippingPerVendorHint },
            { value: "PER_ORDER", label: s.shippingPerOrder, hint: s.shippingPerOrderHint },
          ]}
          disabled={saving}
          onChange={(v) => setEnums((prev) => ({ ...prev, "marketplace.shipping_mode": v }))}
        />
        <RadioGroup
          legend={s.creditBasisLabel}
          name="marketplace-credit-basis"
          value={enums["marketplace.credit_basis"] ?? "COLLECTED"}
          options={creditOptions}
          disabled={saving}
          onChange={(v) => setEnums((prev) => ({ ...prev, "marketplace.credit_basis": v }))}
        />
        <div className="space-y-2">
          <ToggleRow
            label={s.kycPayoutLabel}
            hint={s.kycPayoutHint}
            checked={bools["marketplace.kyc_required_for_payout"] ?? true}
            disabled={saving}
            onText={s.on}
            offText={s.off}
            onChange={(v) => setBools((prev) => ({ ...prev, "marketplace.kyc_required_for_payout": v }))}
          />
          <ToggleRow
            label={s.kycListingLabel}
            hint={s.kycListingHint}
            checked={bools["marketplace.kyc_required_for_listing"] ?? false}
            disabled={saving}
            onText={s.on}
            offText={s.off}
            onChange={(v) => setBools((prev) => ({ ...prev, "marketplace.kyc_required_for_listing": v }))}
          />
        </div>
      </Section>

      <Section icon="refresh-ccw" title={s.stackingTitle} desc={s.stackingDesc}>
        <RadioGroup
          legend={s.stackingTitle}
          hideLegend
          name="programme-stacking-policy"
          value={enums["programme.stacking_policy"] ?? "RESELLER_WINS"}
          options={[
            { value: "RESELLER_WINS", label: s.stackingReseller, hint: s.stackingResellerHint },
            { value: "AFFILIATE_WINS", label: s.stackingAffiliate, hint: s.stackingAffiliateHint },
            { value: "STACK", label: s.stackingStack, hint: s.stackingStackHint },
          ]}
          disabled={saving}
          onChange={(v) => setEnums((prev) => ({ ...prev, "programme.stacking_policy": v }))}
        />
      </Section>

      <Section icon="bell" title={s.notifyTitle} desc={s.notifyDesc}>
        <div className="space-y-2">
          <ToggleRow
            label={s.notifySmsLabel}
            hint={s.notifySmsHint}
            checked={bools["programme.notifications.sms_enabled"] ?? true}
            disabled={saving}
            onText={s.on}
            offText={s.off}
            onChange={(v) => setBools((prev) => ({ ...prev, "programme.notifications.sms_enabled": v }))}
          />
          <ToggleRow
            label={s.notifyEmailLabel}
            hint={s.notifyEmailHint}
            checked={bools["programme.notifications.email_enabled"] ?? true}
            disabled={saving}
            onText={s.on}
            offText={s.off}
            onChange={(v) => setBools((prev) => ({ ...prev, "programme.notifications.email_enabled": v }))}
          />
        </div>
      </Section>

      <section className="rounded-2xl border border-border/60 bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block grow basis-64">
            <span className="text-sm font-medium text-text-main">{shared.reasonLabel}</span>
            <input
              type="text"
              placeholder={s.reasonPlaceholder}
              value={reason}
              disabled={saving}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 block min-h-[44px] w-full rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:border-brand-500 focus:ring-[3px] focus:ring-brand-100"
            />
          </label>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="brand-gradient inline-flex min-h-[44px] items-center rounded-md px-5 text-sm font-semibold text-white shadow-md transition motion-fast hover:shadow-lift hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? s.saving : s.save}
          </button>
        </div>
        <p className="mt-2 text-sm text-text-muted">
          {invalidFields.length > 0
            ? fieldError(invalidFields[0] as NumField)
            : changedKeys.length > 0
              ? interpolate(s.changedCount, { count: changedKeys.length })
              : s.noChange}
        </p>
        {status && (
          <div
            role="status"
            className={`anim-pop-in mt-4 flex items-start gap-3 rounded-lg border px-4 py-3.5 text-sm ${
              statusOk
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
                : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200"
            }`}
          >
            <span aria-hidden="true" className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${statusOk ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300" : "bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300"}`}>
              <Icon name={statusOk ? "check" : "alert"} size={16} />
            </span>
            <p className="leading-relaxed">{status}</p>
          </div>
        )}
      </section>
    </div>
  );
}
