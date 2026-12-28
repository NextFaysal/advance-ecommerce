"use client";

// Admin > Settings > Shipping — per-courier REAL credential forms.
//
// Each provider section writes the exact Settings keys its live
// resolver reads (src/integrations/<provider>-resolver.ts):
//   courier.<provider>.enabled + courier.<provider>.<field>
// Secret fields (suffix rule in src/lib/settings.isSecretSettingKey)
// are encrypted at rest by the Settings API and are NEVER returned —
// the inputs are write-only: blank = keep the saved value, typing
// replaces it. Plain fields (client_id, username, store_id, user_id)
// come back in GET /api/v1/admin/settings -> integrationValues and
// are prefilled. The per-provider `configured` flag from that same GET
// drives the honest status line: live only when enabled AND the
// credential set is present; otherwise bookings stay on the
// sandbox/manual path and the UI says so.
//
// Save/Test call the Settings API contract:
//   GET  /api/v1/admin/settings
//   POST /api/v1/admin/settings       { key, value, reason }
//   POST /api/v1/admin/settings/test  { category: "courier", provider }
// Zones: Inside Dhaka / Outside Dhaka / district.
import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { apiErrorText } from "../../../../src/admin/api-error";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { SETTINGS_STRINGS, type SettingsStrings } from "../strings";
import { PageHeader } from "@/components/ui/page-header";

const inputCls =
  "mt-1 block w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-text-main shadow-xs focus:border-ring focus:outline-none";
const zoneInputCls =
  "w-32 rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-text-main shadow-xs focus:border-ring focus:outline-none";
const saveBtnCls =
  "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition hover:opacity-90";
const testBtnCls =
  "rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-text-main shadow-xs transition duration-fast hover:bg-surface-2";

const PROVIDERS = [
  { key: "steadfast", label: "Steadfast" },
  { key: "pathao", label: "Pathao" },
  { key: "redx", label: "RedX" },
  { key: "paperfly", label: "Paperfly" },
  { key: "ecourier", label: "eCourier" },
] as const;

type ProviderKey = (typeof PROVIDERS)[number]["key"];

interface FieldDef {
  suffix: string;
  labelKey: keyof SettingsStrings;
  secret: boolean;
  /** May be left blank (resolver falls back or the value is unused). */
  optional?: boolean;
}

// The credential set each live resolver requires/uses. webhook_secret
// is the HMAC secret the public webhook receiver verifies against
// (app/api/v1/public/couriers/webhook) — same key for every provider.
const PROVIDER_FIELDS: Record<ProviderKey, FieldDef[]> = {
  steadfast: [
    { suffix: "api_key", labelKey: "shipFApiKey", secret: true },
    { suffix: "secret_key", labelKey: "shipFSecretKey", secret: true },
    { suffix: "webhook_secret", labelKey: "shipFWebhookSecret", secret: true },
    // The official doc copy doesn't expose the API host and third-party
    // packages suggest a different one — the resolver honours this
    // override so the merchant can correct it without a code change.
    { suffix: "base_url", labelKey: "shipFBaseUrl", secret: false, optional: true },
  ],
  pathao: [
    { suffix: "client_id", labelKey: "shipFClientId", secret: false },
    { suffix: "client_secret", labelKey: "shipFClientSecret", secret: true },
    // Optional since the doc-verification wave: Pathao's current flow
    // issues tokens from client_id + client_secret alone, and the
    // store is auto-picked from the API when store_id is blank.
    { suffix: "username", labelKey: "shipFUsername", secret: false, optional: true },
    { suffix: "password", labelKey: "shipFPassword", secret: true, optional: true },
    { suffix: "store_id", labelKey: "shipFStoreId", secret: false, optional: true },
    { suffix: "webhook_secret", labelKey: "shipFWebhookSecret", secret: true },
    { suffix: "base_url", labelKey: "shipFBaseUrl", secret: false, optional: true },
  ],
  redx: [
    { suffix: "access_token", labelKey: "shipFAccessToken", secret: true },
    { suffix: "webhook_secret", labelKey: "shipFWebhookSecret", secret: true },
    { suffix: "base_url", labelKey: "shipFBaseUrl", secret: false, optional: true },
  ],
  paperfly: [
    { suffix: "username", labelKey: "shipFUsername", secret: false },
    { suffix: "password", labelKey: "shipFPassword", secret: true },
    { suffix: "api_key", labelKey: "shipFApiKey", secret: true },
    { suffix: "webhook_secret", labelKey: "shipFWebhookSecret", secret: true },
  ],
  ecourier: [
    { suffix: "user_id", labelKey: "shipFUserId", secret: false },
    { suffix: "api_key", labelKey: "shipFApiKey", secret: true },
    { suffix: "api_secret", labelKey: "shipFApiSecret", secret: true },
    // Mandatory in eCourier's official API doc (v5.5) and required by
    // the resolver — the doc-verification wave caught that this form
    // never collected it, so eCourier could never be configured here.
    { suffix: "package_code", labelKey: "shipFPackageCode", secret: false },
    { suffix: "webhook_secret", labelKey: "shipFWebhookSecret", secret: true },
  ],
};

/* Wave L1-C: the zone rates below write the REAL shipping-engine
 * keys (src/checkout/shipping.ts loadShippingRates). The previous
 * courier.<zone>.charge_poisha keys had no consumer anywhere, so
 * saving zone charges silently changed nothing at checkout; the
 * inputs also never preloaded the saved values. Amounts are typed
 * in TAKA here and stored as integer poisha. */
const RATE_FIELDS = [
  { key: "shipping.inside_dhaka_poisha", labelKey: "shipZoneInside" },
  { key: "shipping.outside_dhaka_poisha", labelKey: "shipZoneOutside" },
  { key: "shipping.pickup_poisha", labelKey: "shipZonePickup" },
  { key: "shipping.free_above_poisha", labelKey: "shipFreeAbove" },
  { key: "shipping.cod_fee_poisha", labelKey: "shipCodFee" },
] as const;

function poishaToTakaInput(raw: string | undefined): string {
  const n = Number(raw);
  if (raw === undefined || raw.trim() === "" || !Number.isFinite(n) || n < 0) return "";
  return (n / 100).toFixed(2).replace(/\.?0+$/, "");
}

function takaToPoisha(raw: string): number | null {
  const n = Number(raw.trim());
  if (raw.trim() === "" || !Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

interface SettingsLoad {
  values: Record<string, string>;
  configured: Record<string, boolean>;
  /** Public settings map — carries the shipping.* rate keys. */
  publicSettings: Record<string, string>;
}

async function postJson(url: string, body: Record<string, string>, s: SettingsStrings, locale: Locale): Promise<{ ok: boolean; message: string }> {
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
            ? s.shipApiMissing
            : (apiErrorText(data.error, locale, interpolate(s.shipSaveFailed, { status: res.status }))),
      };
    }
    return { ok: true, message: data.data?.message ?? s.shipSavedDot };
  } catch {
    return { ok: false, message: s.shipNetwork };
  }
}

function ProviderSection({
  providerKey,
  label,
  load,
  reload,
}: {
  providerKey: ProviderKey;
  label: string;
  load: SettingsLoad | null;
  reload: () => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const fields = PROVIDER_FIELDS[providerKey];
  const [enabled, setEnabled] = useState(false);
  const [plain, setPlain] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // Hydrate from the loaded settings whenever they (re)arrive.
  useEffect(() => {
    if (!load) return;
    setEnabled(load.values[`courier.${providerKey}.enabled`] === "true");
    const next: Record<string, string> = {};
    for (const f of fields) {
      if (!f.secret) next[f.suffix] = load.values[`courier.${providerKey}.${f.suffix}`] ?? "";
    }
    setPlain(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, providerKey]);

  const configured = load?.configured[providerKey] ?? false;
  const derivedStatus = !enabled ? s.shipOff : configured ? s.shipLiveReady : s.shipIncomplete;
  const status = message !== "" ? message : derivedStatus;

  async function handleSave() {
    const reason = interpolate(s.shipReasonCourier, { provider: providerKey });
    const entries: Array<[string, string]> = [[`courier.${providerKey}.enabled`, String(enabled)]];
    for (const f of fields) {
      const value = f.secret ? (secrets[f.suffix] ?? "") : (plain[f.suffix] ?? "");
      if (f.secret && value === "") continue; // blank secret = keep saved value
      entries.push([`courier.${providerKey}.${f.suffix}`, value]);
    }
    for (const [key, value] of entries) {
      const result = await postJson("/api/v1/admin/settings", { key, value, reason }, s, locale);
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
    }
    setSecrets({});
    setMessage(s.shipSaved);
    reload();
  }

  async function handleTest() {
    const result = await postJson("/api/v1/admin/settings/test", {
      category: "courier",
      provider: providerKey,
    }, s, locale);
    setMessage(result.ok ? s.shipTestPassed : result.message);
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-5 shadow-card">
      <h2 className="font-display text-base font-semibold text-text-main">{label}</h2>
      <p className="mt-1 text-sm text-text-muted">{s.shipKeysFrom}</p>
      <div className="mt-4">
        <label className="flex items-center gap-2 text-sm font-medium text-text-main">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
          />
          {s.shipEnabled}
        </label>
      </div>
      <div className="mt-4 grid max-w-2xl gap-4 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.suffix} className="block text-xs font-semibold text-text-main">
            {s[f.labelKey]}
            {f.optional && <span className="font-normal text-text-muted"> ({s.shipOptional})</span>}
            <input
              type={f.secret ? "password" : "text"}
              placeholder={f.secret ? "••••••••" : ""}
              value={f.secret ? (secrets[f.suffix] ?? "") : (plain[f.suffix] ?? "")}
              onChange={(e) =>
                f.secret
                  ? setSecrets((v) => ({ ...v, [f.suffix]: e.target.value }))
                  : setPlain((v) => ({ ...v, [f.suffix]: e.target.value }))
              }
              autoComplete="off"
              className={inputCls}
            />
            {f.secret && <span className="mt-1 block font-normal text-text-muted">{s.shipSecretKeep}</span>}
          </label>
        ))}
      </div>
      <div className="mt-4 max-w-2xl">
        <p className="text-xs font-semibold text-text-main">{s.shipWebhook}</p>
        <p className="mt-1 break-all rounded-lg bg-surface-2 px-2.5 py-1.5 font-mono text-xs text-text-muted">
          {origin}/api/v1/public/couriers/webhook?provider={providerKey}
        </p>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        <p className="mr-auto text-sm text-text-muted">{s.shipStatusPrefix}{status}</p>
        <button type="button" onClick={handleSave} className={saveBtnCls}>
          {s.shipSave}
        </button>
        <button type="button" onClick={handleTest} className={testBtnCls}>
          {s.shipTest}
        </button>
      </div>
      <p className="mt-2 text-xs text-text-muted">{s.shipSaveThenTest}</p>
    </section>
  );
}

function ZonesSection({ load, reload }: { load: SettingsLoad | null; reload: () => void }) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  // Hydrate once the saved rates arrive; never clobber typed edits
  // on a later reload (dirty flag, same guard as provider secrets).
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!load || dirty) return;
    const next: Record<string, string> = {};
    for (const f of RATE_FIELDS) next[f.key] = poishaToTakaInput(load.publicSettings[f.key]);
    setAmounts(next);
  }, [load, dirty]);

  async function handleSave() {
    setSaving(true);
    for (const f of RATE_FIELDS) {
      const poisha = takaToPoisha(amounts[f.key] ?? "");
      if (poisha === null) continue; // blank/invalid = keep saved value
      const result = await postJson("/api/v1/admin/settings", {
        key: f.key,
        value: String(poisha),
        reason: s.shipReasonCharge,
      }, s, locale);
      if (!result.ok) {
        setSaving(false);
        setStatus(result.message);
        return;
      }
    }
    setSaving(false);
    setDirty(false);
    setStatus(s.shipSaved);
    reload();
  }

  return (
    <section className="rounded-3xl border border-border/60 bg-card p-5 shadow-card">
      <h2 className="font-display text-base font-semibold text-text-main">{s.shipZonesTitle}</h2>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-text-muted">{s.shipZonesHint}</p>
      {load === null ? (
        <p className="mt-4 text-sm text-text-muted">{s.shipZonesLoading}</p>
      ) : (
        <div className="mt-4 space-y-3">
          {RATE_FIELDS.map((f) => (
            <div key={f.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <span className="w-44 shrink-0 font-medium text-text-main">
                {f.key === "shipping.free_above_poisha" || f.key === "shipping.cod_fee_poisha"
                  ? s[f.labelKey]
                  : `${s[f.labelKey]} — ${s.shipCharge}`}
              </span>
              <input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                placeholder="0"
                aria-label={s[f.labelKey]}
                value={amounts[f.key] ?? ""}
                onChange={(e) => {
                  setDirty(true);
                  setAmounts((a) => ({ ...a, [f.key]: e.target.value }));
                }}
                className={zoneInputCls}
              />
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        {status !== "" && <p className="mr-auto text-sm text-text-muted">{s.shipStatusPrefix}{status}</p>}
        <button type="button" onClick={() => void handleSave()} disabled={saving || load === null} className={`${saveBtnCls} ml-auto disabled:opacity-50`}>
          {s.shipSaveZones}
        </button>
      </div>
      <p className="mt-3 text-sm text-text-muted">{s.shipCodNote}</p>
    </section>
  );
}

export default function ShippingSettingsPage() {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const [load, setLoad] = useState<SettingsLoad | null>(null);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/admin/settings");
      const data = (await res.json().catch(() => ({}))) as {
        data?: {
          integrationValues?: Record<string, string>;
          publicSettings?: Record<string, string>;
          integrations?: { courier?: Array<{ provider: string; configured: boolean }> };
        };
      };
      const configured: Record<string, boolean> = {};
      for (const row of data.data?.integrations?.courier ?? []) configured[row.provider] = row.configured;
      setLoad({ values: data.data?.integrationValues ?? {}, configured, publicSettings: data.data?.publicSettings ?? {} });
    } catch {
      setLoad({ values: {}, configured: {}, publicSettings: {} });
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <main className="min-w-0">
      <PageHeader title={s.shipTitle} description={s.shipIntro} />
      <div className="space-y-6">
        {PROVIDERS.map((provider) => (
          <ProviderSection key={provider.key} providerKey={provider.key} label={provider.label} load={load} reload={reload} />
        ))}
        <ZonesSection load={load} reload={reload} />
      </div>
    </main>
  );
}
