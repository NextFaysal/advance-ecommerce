"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";

// AI tools settings card (wave M8) — edits the media.ai_* /
// media.bgremove_* settings through the canonical POST
// /api/v1/admin/settings (the watermark-card pattern: audited, one
// POST per changed key; saving requires settings.edit on top of
// media.manage — a 403 is surfaced with that explanation, never
// swallowed). Initial values are resolved server-side by the page.
// The two API keys are WRITE-ONLY: the page passes down only
// whether a key is set, the inputs start empty, and an untouched
// (empty) key field is never POSTed — a key value never travels
// back to the browser. With provider "none" / no keys saved, the
// library hides the AI actions entirely (the seam stays inert).

export interface MediaAiInitial {
  provider: "" | "openai" | "custom";
  model: string;
  baseUrl: string;
  aiKeySet: boolean;
  bgEndpoint: string;
  bgKeyHeader: string;
  bgKeySet: boolean;
}

const selectClass =
  "min-h-[44px] rounded-xl border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function MediaAiCard({
  initial,
  canManage,
}: {
  initial: MediaAiInitial;
  canManage: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);
  const isBn = locale === "bn";

  const [provider, setProvider] = useState<MediaAiInitial["provider"]>(initial.provider);
  const [model, setModel] = useState(initial.model);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [aiKey, setAiKey] = useState("");
  const [aiKeySet, setAiKeySet] = useState(initial.aiKeySet);
  const [bgEndpoint, setBgEndpoint] = useState(initial.bgEndpoint);
  const [bgKeyHeader, setBgKeyHeader] = useState(initial.bgKeyHeader);
  const [bgKey, setBgKey] = useState("");
  const [bgKeySet, setBgKeySet] = useState(initial.bgKeySet);
  const [saved, setSaved] = useState({
    provider: initial.provider,
    model: initial.model,
    baseUrl: initial.baseUrl,
    bgEndpoint: initial.bgEndpoint,
    bgKeyHeader: initial.bgKeyHeader,
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const disabled = !canManage || saving;

  async function handleSave() {
    const fields: { key: string; value: string; changed: boolean }[] = [
      { key: "media.ai_provider", value: provider, changed: provider !== saved.provider },
      { key: "media.ai_model", value: model.trim(), changed: model.trim() !== saved.model },
      { key: "media.ai_base_url", value: baseUrl.trim(), changed: baseUrl.trim() !== saved.baseUrl },
      // Write-only secrets: an empty field means "keep the stored
      // key", so only a typed value is ever sent.
      { key: "media.ai_api_key", value: aiKey, changed: aiKey !== "" },
      { key: "media.bgremove_endpoint", value: bgEndpoint.trim(), changed: bgEndpoint.trim() !== saved.bgEndpoint },
      {
        key: "media.bgremove_api_key_header",
        value: bgKeyHeader.trim() || "X-Api-Key",
        changed: (bgKeyHeader.trim() || "X-Api-Key") !== saved.bgKeyHeader,
      },
      { key: "media.bgremove_api_key", value: bgKey, changed: bgKey !== "" },
    ];
    const changed = fields.filter((f) => f.changed);
    if (changed.length === 0) {
      setStatus({ tone: "success", text: s.aiSaved });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const reason = isBn ? "মিডিয়া AI সেটিংস আপডেট" : "Media AI settings update";
      const results = await Promise.all(
        changed.map(async (field) => {
          const res = await fetch("/api/v1/admin/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: field.key, value: field.value, reason }),
          });
          return res.status;
        }),
      );
      const forbidden = results.includes(403);
      const failed = results.find((code) => code < 200 || code >= 300);
      if (failed !== undefined) {
        setStatus({
          tone: "error",
          text: forbidden ? s.aiNeedSettingsEdit : interpolate(s.aiSaveFailed, { status: failed }),
        });
        return;
      }
      setSaved({
        provider,
        model: model.trim(),
        baseUrl: baseUrl.trim(),
        bgEndpoint: bgEndpoint.trim(),
        bgKeyHeader: bgKeyHeader.trim() || "X-Api-Key",
      });
      if (aiKey !== "") {
        setAiKeySet(true);
        setAiKey("");
      }
      if (bgKey !== "") {
        setBgKeySet(true);
        setBgKey("");
      }
      setStatus({ tone: "success", text: s.aiSaved });
    } catch {
      setStatus({ tone: "error", text: interpolate(s.aiSaveFailed, { status: 0 }) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
      <h2 className="text-sm font-semibold text-text-main">{s.aiCardTitle}</h2>
      <p className="mt-1 max-w-3xl text-xs leading-relaxed text-text-muted">{s.aiCardDesc}</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5">
          <span className="text-sm font-medium text-text-main">{s.aiProviderLabel}</span>
          <select
            className={selectClass}
            value={provider}
            disabled={disabled}
            onChange={(e) => setProvider(e.target.value as MediaAiInitial["provider"])}
          >
            <option value="">{s.aiProviderNone}</option>
            <option value="openai">{s.aiProviderOpenai}</option>
            <option value="custom">{s.aiProviderCustom}</option>
          </select>
        </label>
        <Input
          label={s.aiModelLabel}
          name="mediaAiModel"
          value={model}
          disabled={disabled}
          onChange={(e) => setModel(e.target.value)}
          placeholder="gpt-4o-mini"
          maxLength={128}
        />
        <Input
          label={s.aiBaseUrlLabel}
          name="mediaAiBaseUrl"
          value={baseUrl}
          disabled={disabled}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder={s.aiBaseUrlPh}
          maxLength={512}
        />
        <Input
          label={s.aiApiKeyLabel}
          name="mediaAiApiKey"
          type="password"
          value={aiKey}
          disabled={disabled}
          onChange={(e) => setAiKey(e.target.value)}
          placeholder="sk-…"
          helper={aiKeySet ? s.aiKeySetNote : s.aiKeyNotSetNote}
          maxLength={512}
          autoComplete="off"
        />
        <Input
          label={s.aiBgEndpointLabel}
          name="mediaBgEndpoint"
          value={bgEndpoint}
          disabled={disabled}
          onChange={(e) => setBgEndpoint(e.target.value)}
          placeholder={s.aiBgEndpointPh}
          maxLength={512}
        />
        <Input
          label={s.aiBgKeyHeaderLabel}
          name="mediaBgKeyHeader"
          value={bgKeyHeader}
          disabled={disabled}
          onChange={(e) => setBgKeyHeader(e.target.value)}
          placeholder="X-Api-Key"
          maxLength={64}
        />
        <Input
          label={s.aiBgApiKeyLabel}
          name="mediaBgApiKey"
          type="password"
          value={bgKey}
          disabled={disabled}
          onChange={(e) => setBgKey(e.target.value)}
          placeholder="…"
          helper={bgKeySet ? s.aiKeySetNote : s.aiKeyNotSetNote}
          maxLength={512}
          autoComplete="off"
        />
      </div>
      {canManage ? (
        <div className="mt-4">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? s.aiSaving : s.aiSave}
          </Button>
        </div>
      ) : null}
      {status ? (
        <p role="status" className={`mt-3 text-sm ${status.tone === "success" ? "text-success" : "text-danger"}`}>
          {status.text}
        </p>
      ) : null}
    </section>
  );
}
