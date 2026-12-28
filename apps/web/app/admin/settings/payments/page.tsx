"use client";

// Admin > Settings > Payments — Agent 5 shell, wired by Agent 9.
// Save/Test now call the Settings API contract in
// src/integrations/sandbox/SETTINGS-API-CONTRACT.md:
//   POST /api/v1/admin/settings       { key, value, reason }
//   POST /api/v1/admin/settings/test  { category: "payment", provider }
// That API route does NOT exist yet (settings owner's file). If it is
// missing or rejects, this page shows the error — it never fakes success.
// Wave 1C: dedicated credential cards (below) DO write the real named
// gateway keys (payment.bkash.* / payment.nagad.* /
// payment.sslcommerz.*) the ADV-4 resolvers read — write-only secret
// inputs, presence booleans only from GET /api/v1/admin/settings
// (integrationPresence), values never come back to the browser.
// Live-mode guard (wave 2C): live cannot be saved until the gateway's
// REAL credential fields are all present in Settings — the same field
// lists the resolvers require (BKASH_REQUIRED_FIELDS /
// LIVE_PAYMENT_REQUIRED_FIELDS), checked against the presence map.
// The old payment.<method>.credential_ref value is retired: no
// adapter ever read it, so this page no longer writes or asks for it
// (rows already stored stay harmless in the Settings table).
// UI copy: doc-30 dictionary (../strings-b) — locale-selected, no mixing.
import { useEffect, useRef, useState } from "react";
import { isAdapterlessGatewayMethod } from "../../../../src/checkout/payment-methods";
import { useLocale } from "@/i18n/LocaleProvider";
import { apiErrorText } from "../../../../src/admin/api-error";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { SETTINGS_B_STRINGS, type SettingsBStrings } from "../strings-b";
import { PageHeader } from "@/components/ui/page-header";

const inputCls =
  "mt-1 block w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-text-main shadow-xs focus:border-ring focus:outline-none";
const inlineInputCls =
  "ml-2 rounded-lg border border-input bg-background px-2 py-1.5 text-sm text-text-main shadow-xs focus:border-ring focus:outline-none";
const saveBtnCls =
  "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition hover:opacity-90";
const testBtnCls =
  "rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-text-main shadow-xs transition duration-fast hover:bg-surface-2";

const METHODS = [
  { key: "cod", label: "COD" },
  { key: "bkash", label: "bKash" },
  { key: "nagad", label: "Nagad" },
  { key: "rocket", label: "Rocket" },
  { key: "upay", label: "Upay" },
  { key: "sslcommerz", label: "SSLCommerz" },
  { key: "aamarpay", label: "AamarPay" },
  { key: "shurjopay", label: "ShurjoPay" },
  { key: "stripe", label: "Stripe (optional)" },
  { key: "paypal", label: "PayPal (optional)" },
] as const;

type MethodKey = (typeof METHODS)[number]["key"];

interface MethodState {
  enabled: boolean;
  mode: "sandbox" | "live";
  minPoisha: string;
  maxPoisha: string;
  feePoisha: string;
  status: string;
  merchantNumber: string;
  accountName: string;
}

function initialState(s: SettingsBStrings): MethodState {
  return {
    enabled: false,
    mode: "sandbox",
    minPoisha: "",
    maxPoisha: "",
    feePoisha: "0",
    status: s.payNotConnected,
    merchantNumber: "",
    accountName: "",
  };
}

async function postJson(
  url: string,
  body: Record<string, string>,
  s: SettingsBStrings,
  locale: Locale,
): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as {
      data?: { message?: string };
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        message:
          res.status === 404
            ? s.payApiMissing
            : (apiErrorText(data.error, locale, interpolate(s.paySaveFailed, { status: res.status }))),
      };
    }
    return { ok: true, message: data.data?.message ?? s.paySaved };
  } catch {
    return { ok: false, message: s.payNetworkError };
  }
}

/* ------------------------------------------------------------------ */
/* Wave 1C — dedicated gateway credential cards. Field lists are      */
/* EXACTLY the keys the live resolvers read:                          */
/*   bKash:      BKASH_REQUIRED_FIELDS in src/integrations/bkash/     */
/*               resolver.ts (username/password/app_key/app_secret)   */
/*   Nagad:      LIVE_PAYMENT_REQUIRED_FIELDS in src/payments/        */
/*               live-gateways.ts (merchant_id/account_number/        */
/*               merchant_private_key/nagad_public_key)               */
/*   SSLCommerz: same record (store_id/store_password)                */
/* Secret fields are WRITE-ONLY: inputs start empty, the stored value */
/* is never fetched or shown — only a set/not-set presence boolean    */
/* (GET /api/v1/admin/settings -> integrationPresence). Plain         */
/* identifier fields (username, merchant_id, account_number,          */
/* store_id) prefill from integrationValues like other settings       */
/* forms. bKash app_key is treated write-only here on purpose: it is  */
/* a credential half even though the settings store keeps it plain.   */
/* ------------------------------------------------------------------ */

type GatewayKey = "bkash" | "nagad" | "sslcommerz";

interface GatewayFieldDef {
  field: string;
  /** Technical field name — same in both locales (SMS card pattern). */
  label: string;
  secret: boolean;
  pem?: boolean;
  placeholder?: string;
}

const GATEWAY_CREDENTIAL_FIELDS: Record<GatewayKey, GatewayFieldDef[]> = {
  bkash: [
    { field: "username", label: "Username", secret: false, placeholder: "bKash merchant username" },
    { field: "password", label: "Password", secret: true },
    { field: "app_key", label: "App Key", secret: true },
    { field: "app_secret", label: "App Secret", secret: true },
  ],
  nagad: [
    { field: "merchant_id", label: "Merchant ID", secret: false, placeholder: "Nagad-issued merchant id" },
    { field: "account_number", label: "Account Number (merchant MSISDN)", secret: false, placeholder: "01XXXXXXXXX" },
    { field: "merchant_private_key", label: "Merchant Private Key (PEM)", secret: true, pem: true },
    { field: "nagad_public_key", label: "Nagad Public Key (PEM)", secret: true, pem: true },
  ],
  sslcommerz: [
    { field: "store_id", label: "Store ID", secret: false, placeholder: "SSLCommerz-issued store id" },
    { field: "store_password", label: "Store Password", secret: true },
  ],
};

const GATEWAY_DESC_KEYS: Record<GatewayKey, "payBkashCredDesc" | "payNagadCredDesc" | "paySslCredDesc"> = {
  bkash: "payBkashCredDesc",
  nagad: "payNagadCredDesc",
  sslcommerz: "paySslCredDesc",
};

const GATEWAYS: { key: GatewayKey; label: string }[] = [
  { key: "bkash", label: "bKash" },
  { key: "nagad", label: "Nagad" },
  { key: "sslcommerz", label: "SSLCommerz" },
];

/* Wave 2C — the live-mode guard's required-field lists. These mirror
 * the server-side diagnoses EXACTLY (client components cannot import
 * the server resolvers): bkash <- BKASH_REQUIRED_FIELDS in
 * src/integrations/bkash/resolver.ts; nagad / sslcommerz / upay <-
 * LIVE_PAYMENT_REQUIRED_FIELDS in src/payments/live-gateways.ts. The
 * three card gateways reuse their card field lists, so the guard and
 * the cards can never drift apart on this page. Methods absent here
 * (cod, rocket, adapterless gateways) have no live credential
 * diagnosis — no credential check applies to their mode save. */
const UPAY_REQUIRED_FIELDS: readonly string[] = ["merchant_id", "merchant_key", "merchant_code"];

const LIVE_GUARD_REQUIRED_FIELDS: Partial<Record<MethodKey, readonly string[]>> = {
  bkash: GATEWAY_CREDENTIAL_FIELDS.bkash.map((def) => def.field),
  nagad: GATEWAY_CREDENTIAL_FIELDS.nagad.map((def) => def.field),
  sslcommerz: GATEWAY_CREDENTIAL_FIELDS.sslcommerz.map((def) => def.field),
  upay: UPAY_REQUIRED_FIELDS,
};

interface GatewaySettingsData {
  presence: Record<string, boolean>;
  values: Record<string, string>;
}

function GatewayCredentialCard({
  gateway,
  label,
  s,
  data,
  onSaved,
}: {
  gateway: GatewayKey;
  label: string;
  s: SettingsBStrings;
  data: GatewaySettingsData | null;
  /** Wave 2C: tells the page which keys were just written, so the
   *  method sections' live-mode guard sees fresh presence without a
   *  page reload. */
  onSaved?: (keys: string[]) => void;
}) {
  const { locale } = useLocale();
  const fields = GATEWAY_CREDENTIAL_FIELDS[gateway];
  const keyOf = (field: string) => `payment.${gateway}.${field}`;
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [loadedPlain, setLoadedPlain] = useState<Record<string, string>>({});
  const [present, setPresent] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<string>(s.payNotConnected);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    const plain: Record<string, string> = {};
    const pres: Record<string, boolean> = {};
    const init: Record<string, string> = {};
    for (const def of fields) {
      pres[def.field] = data.presence[keyOf(def.field)] === true;
      if (!def.secret) {
        plain[def.field] = data.values[keyOf(def.field)] ?? "";
        init[def.field] = plain[def.field];
      }
    }
    setLoadedPlain(plain);
    setPresent(pres);
    setInputs(init);
    // fields/keyOf are stable per gateway; reload only when data arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const missing = fields.filter((def) => !present[def.field]);
  const set = (field: string, value: string) => setInputs((prev) => ({ ...prev, [field]: value }));

  async function handleSave() {
    const writes: Array<[string, string]> = [];
    for (const def of fields) {
      const raw = inputs[def.field] ?? "";
      if (def.secret) {
        // Write-only: blank keeps the stored credential.
        if (raw.trim() !== "") writes.push([keyOf(def.field), raw.trim()]);
      } else if (raw !== (loadedPlain[def.field] ?? "")) {
        writes.push([keyOf(def.field), raw]);
      }
    }
    if (writes.length === 0) {
      setStatus(s.payCredNoChanges);
      return;
    }
    setBusy(true);
    for (const [key, value] of writes) {
      const result = await postJson(
        "/api/v1/admin/settings",
        { key, value, reason: `Update ${gateway} gateway credentials from Settings UI` },
        s,
        locale,
      );
      if (!result.ok) {
        setStatus(result.message);
        setBusy(false);
        return;
      }
    }
    setPresent((prev) => {
      const next = { ...prev };
      for (const [key] of writes) next[key.slice(`payment.${gateway}.`.length)] = true;
      return next;
    });
    setLoadedPlain((prev) => {
      const next = { ...prev };
      for (const def of fields) {
        if (!def.secret && writes.some(([key]) => key === keyOf(def.field))) {
          next[def.field] = inputs[def.field] ?? "";
        }
      }
      return next;
    });
    setInputs((prev) => {
      const next = { ...prev };
      for (const def of fields) if (def.secret) next[def.field] = "";
      return next;
    });
    onSaved?.(writes.map(([key]) => key));
    setStatus(s.payCredSaved);
    setBusy(false);
  }

  async function handleTest() {
    setBusy(true);
    // The server message is shown verbatim: bKash runs a REAL token
    // grant; Nagad/SSLCommerz answer with their diagnosis (missing
    // fields named, or an explicit "no probe exists" notice) — this
    // card never relabels a non-probe as a pass.
    const result = await postJson("/api/v1/admin/settings/test", { category: "payment", provider: gateway }, s, locale);
    setStatus(result.message);
    setBusy(false);
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-base font-semibold text-text-main">{label}</h3>
        {missing.length === 0 ? (
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
            {s.payCredAllSet}
          </span>
        ) : (
          <span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-semibold text-warning-solid">
            {interpolate(s.payCredMissingFields, { fields: missing.map((def) => def.field).join(", ") })}
          </span>
        )}
      </div>
      <p className="mt-2 text-[13px] text-text-muted">{s[GATEWAY_DESC_KEYS[gateway]]}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {fields.map((def) => (
          <label key={def.field} className={`block text-xs font-semibold text-text-main ${def.pem ? "sm:col-span-2" : ""}`}>
            {def.label}
            {def.secret ? (
              <span className="ml-2 font-normal text-text-muted">{present[def.field] ? s.secretSet : s.secretNotSet}</span>
            ) : null}
            {def.pem ? (
              <>
                <textarea
                  rows={4}
                  value={inputs[def.field] ?? ""}
                  onChange={(e) => set(def.field, e.target.value)}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  autoComplete="off"
                  className={`${inputCls} font-mono text-xs`}
                />
                <span className="mt-1 block font-normal text-text-muted">{s.payPemHint}</span>
              </>
            ) : (
              <input
                type={def.secret ? "password" : "text"}
                value={inputs[def.field] ?? ""}
                onChange={(e) => set(def.field, e.target.value)}
                placeholder={def.secret ? "••••••••" : def.placeholder}
                autoComplete="off"
                className={inputCls}
              />
            )}
          </label>
        ))}
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        <p className="mr-auto text-sm text-text-muted">{interpolate(s.payStatus, { status })}</p>
        <button type="button" onClick={handleSave} disabled={busy} className={saveBtnCls}>
          {s.paySaveBtn}
        </button>
        <button type="button" onClick={handleTest} disabled={busy} className={testBtnCls}>
          {s.payTestBtn}
        </button>
      </div>
    </section>
  );
}

function MethodSection({
  methodKey,
  label,
  s,
  presence,
  values,
}: {
  methodKey: MethodKey;
  label: string;
  s: SettingsBStrings;
  /** Saved-Settings presence booleans (payment.<method>.<field>) —
   *  the live-mode guard's only evidence; null = not loaded yet,
   *  which counts as "not present" (the guard fails closed). */
  presence: Record<string, boolean> | null;
  /** Saved non-secret values (integrationValues). Wave L1-C: the
   *  section used to start from enabled=false / mode=sandbox and
   *  never preload, so a live method LOOKED off and pressing Save
   *  silently turned it off. Hydrate from the saved values once;
   *  a dirty flag keeps later reloads from clobbering typed edits. */
  values: Record<string, string> | null;
}) {
  const { locale } = useLocale();
  const [state, setState] = useState<MethodState>(() => initialState(s));
  const dirtyRef = useRef(false);
  const set = (patch: Partial<MethodState>) => {
    dirtyRef.current = true;
    setState((prev) => ({ ...prev, ...patch }));
  };
  useEffect(() => {
    if (!values || dirtyRef.current) return;
    const get = (field: string) => values[`payment.${methodKey}.${field}`];
    setState((prev) => ({
      ...prev,
      enabled: get("enabled") === "true",
      mode: get("mode") === "live" ? "live" : "sandbox",
      minPoisha: get("min_poisha") ?? prev.minPoisha,
      maxPoisha: get("max_poisha") ?? prev.maxPoisha,
      feePoisha: get("fee_poisha") ?? prev.feePoisha,
      merchantNumber: get("merchant_number") ?? prev.merchantNumber,
      accountName: get("account_name") ?? prev.accountName,
      status: s.payLoadedStatus,
    }));
  }, [values, methodKey, s]);
  const adapterless = isAdapterlessGatewayMethod(methodKey);

  async function handleSave() {
    if (state.mode === "live") {
      // Wave 2C guard: the gateway's REAL credential fields (what the
      // resolvers read) must all be present in saved Settings. The
      // retired credential_ref plays no part — it never unlocked any
      // adapter. Sandbox mode keeps no credential guard, as before.
      const required = LIVE_GUARD_REQUIRED_FIELDS[methodKey];
      if (required) {
        const missing = required.filter((field) => presence?.[`payment.${methodKey}.${field}`] !== true);
        if (missing.length > 0) {
          set({
            status: interpolate(s.payLiveGuardMissing, { method: label, fields: missing.join(", ") }),
          });
          return;
        }
      }
    }
    const entries: Array<[string, string]> = [
      [`payment.${methodKey}.enabled`, String(adapterless ? false : state.enabled)],
      [`payment.${methodKey}.mode`, state.mode],
      [`payment.${methodKey}.min_poisha`, state.minPoisha],
      [`payment.${methodKey}.max_poisha`, state.maxPoisha],
      [`payment.${methodKey}.fee_poisha`, state.feePoisha],
    ];
    if (methodKey === "rocket") {
      entries.push([`payment.rocket.merchant_number`, state.merchantNumber]);
      entries.push([`payment.rocket.account_name`, state.accountName]);
    }
    for (const [key, value] of entries) {
      if (value === "" && !key.endsWith(".enabled") && !key.endsWith(".mode")) continue;
      const result = await postJson(
        "/api/v1/admin/settings",
        { key, value, reason: `Update payment method ${methodKey} from Settings UI` },
        s,
        locale,
      );
      if (!result.ok) {
        set({ status: result.message });
        return;
      }
    }
    set({ status: s.paySavedViaApi });
  }

  async function handleTest() {
    const result = await postJson(
      "/api/v1/admin/settings/test",
      { category: "payment", provider: methodKey },
      s,
      locale,
    );
    set({ status: result.ok ? s.payTestPassed : result.message });
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-base font-semibold text-text-main">{label}</h2>
        {adapterless ? (
          <span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-semibold text-warning-solid">
            {s.payAdapterBadge}
          </span>
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-sm font-medium text-text-main">
          <input
            type="checkbox"
            checked={adapterless ? false : state.enabled}
            disabled={adapterless}
            onChange={(e) => set({ enabled: e.target.checked })}
            className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
          />
          {s.payEnabled}
        </label>
        <label className="text-sm font-medium text-text-main">
          {s.payMode}
          <select value={state.mode} onChange={(e) => set({ mode: e.target.value as MethodState["mode"] })} className={inlineInputCls}>
            <option value="sandbox">sandbox</option>
            <option value="live">live</option>
          </select>
        </label>
      </div>
      {adapterless ? (
        <p className="mt-2 text-[13px] text-warning-solid">{s.payAdapterNote}</p>
      ) : null}
      {methodKey === "rocket" ? (
        <div className="mt-4">
          <p className="text-[13px] text-text-muted">{s.payRocketNote}</p>
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-text-main">
              {s.payRocketNumber}
              <input
                type="tel"
                placeholder="01XXXXXXXXX"
                value={state.merchantNumber}
                onChange={(e) => set({ merchantNumber: e.target.value })}
                autoComplete="off"
                className={inputCls}
              />
            </label>
            <label className="block text-xs font-semibold text-text-main">
              {s.payRocketName}
              <input
                type="text"
                placeholder={s.payRocketNamePlaceholder}
                value={state.accountName}
                onChange={(e) => set({ accountName: e.target.value })}
                autoComplete="off"
                className={inputCls}
              />
            </label>
          </div>
        </div>
      ) : null}
      {methodKey === "upay" ? (
        <p className="mt-4 text-[13px] text-text-muted">{s.payUpayNote}</p>
      ) : null}
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label className="block text-xs font-semibold text-text-main">
          {s.payMin}
          <input type="number" placeholder="0" value={state.minPoisha} onChange={(e) => set({ minPoisha: e.target.value })} className={inputCls} />
        </label>
        <label className="block text-xs font-semibold text-text-main">
          {s.payMax}
          <input type="number" placeholder="—" value={state.maxPoisha} onChange={(e) => set({ maxPoisha: e.target.value })} className={inputCls} />
        </label>
        <label className="block text-xs font-semibold text-text-main">
          {s.payFee}
          <input type="number" placeholder="0" value={state.feePoisha} onChange={(e) => set({ feePoisha: e.target.value })} className={inputCls} />
        </label>
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-warning-solid">{s.payLimitsNote}</p>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        <p className="mr-auto text-sm text-text-muted">{interpolate(s.payStatus, { status: state.status })}</p>
        <button type="button" onClick={handleSave} className={saveBtnCls}>
          {s.paySaveBtn}
        </button>
        <button type="button" onClick={handleTest} className={testBtnCls}>
          {s.payTestBtn}
        </button>
      </div>
    </section>
  );
}

export default function PaymentsSettingsPage() {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_B_STRINGS);
  const [gatewayData, setGatewayData] = useState<GatewaySettingsData | null>(null);

  useEffect(() => {
    fetch("/api/v1/admin/settings")
      .then((res) => res.json())
      .then((payload) => {
        if (payload?.data) {
          setGatewayData({
            presence: payload.data.integrationPresence ?? {},
            values: payload.data.integrationValues ?? {},
          });
        }
      })
      .catch(() => {});
  }, []);

  /** Wave 2C: credential-card saves refresh the shared presence map,
   *  so a method section's live-mode guard passes immediately after
   *  its credentials are saved — no page reload needed. */
  const markPresent = (keys: string[]) => {
    setGatewayData((prev) => {
      const base: GatewaySettingsData = prev ?? { presence: {}, values: {} };
      const presence = { ...base.presence };
      for (const key of keys) presence[key] = true;
      return { ...base, presence };
    });
  };

  return (
    <main className="min-w-0">
      <PageHeader title={s.payTitle} description={s.payIntro} />
      <div className="space-y-6">
        <div className="space-y-1.5 rounded-2xl border border-border/60 bg-surface-2/40 p-4 text-sm leading-relaxed text-text-muted">
          <p>{s.payCheckoutNote}</p>
          <p>{s.payTrxRule}</p>
          <p>{s.payManualNote}</p>
        </div>
        {METHODS.map((method) => (
          <MethodSection
            key={method.key}
            methodKey={method.key}
            label={method.label}
            s={s}
            presence={gatewayData?.presence ?? null}
            values={gatewayData?.values ?? null}
          />
        ))}
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-lg font-semibold text-text-main">{s.payCredHeading}</h2>
            <p className="mt-1 text-sm leading-relaxed text-text-muted">{s.payCredIntro}</p>
          </div>
          {GATEWAYS.map((gateway) => (
            <GatewayCredentialCard
              key={gateway.key}
              gateway={gateway.key}
              label={gateway.label}
              s={s}
              data={gatewayData}
              onSaved={markPresent}
            />
          ))}
        </div>
        <p className="text-sm text-text-muted">{s.payFooterNote}</p>
      </div>
    </main>
  );
}
