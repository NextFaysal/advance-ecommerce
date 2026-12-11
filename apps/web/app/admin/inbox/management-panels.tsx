"use client";

/**
 * Inbox management panels (W4/W5): WhatsApp template registry
 * (list/sync/create with honest LOCAL/PENDING/APPROVED status),
 * quick-reply editor CRUD, auto-reply rules editor CRUD + master
 * toggle / working hours via the existing Admin Settings API
 * (POST /api/v1/admin/settings {key,value,reason}; f_commerce.* keys
 * are general/non-secret, so settings.edit is the bar — a 403 is
 * surfaced honestly with a link to Admin Settings).
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { interpolate, type Locale } from "@/i18n/locale";
import type { InboxStrings } from "./strings";
import {
  ALL_CHANNELS,
  SkeletonRows,
  channelLabel,
  chipClass,
  inboxApi,
  inboxApiMeta,
  inputClass,
  labelClass,
  smallButtonClass,
  type AutoReplyRuleView,
  type QuickReplyView,
  type WaTemplateView,
} from "./inbox-shared";

type Tab = "templates" | "quick" | "auto";

function Notice({
  notice,
}: {
  notice: { kind: "ok" | "warn" | "error"; text: string } | null;
}) {
  if (!notice) return null;
  return (
    <p
      role={notice.kind === "error" ? "alert" : "status"}
      className={`mb-3 rounded-xl px-3 py-2 text-xs ${
        notice.kind === "ok"
          ? "bg-success-soft text-text-main"
          : notice.kind === "warn"
            ? "bg-warning-soft text-text-main"
            : "bg-danger-soft text-danger"
      }`}
    >
      {notice.text}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

function TemplatesPanel({ s, locale }: { s: InboxStrings; locale: Locale }) {
  const [templates, setTemplates] = useState<WaTemplateView[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [missing, setMissing] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [language, setLanguage] = useState(locale === "bn" ? "bn" : "en");
  const [category, setCategory] = useState("UTILITY");
  const [bodyText, setBodyText] = useState("");

  const load = useCallback(async () => {
    const res = await inboxApi<{
      templates: WaTemplateView[];
      whatsappBusinessConfigured: boolean;
      missingFields: string[];
    }>("/api/v1/admin/inbox/templates", locale, s.genericLoadFailed);
    if (res.ok && res.data) {
      setTemplates(res.data.templates);
      setConfigured(res.data.whatsappBusinessConfigured);
      setMissing(res.data.missingFields ?? []);
    } else {
      setTemplates([]);
      setNotice({
        kind: "error",
        text: interpolate(s.genericLoadFailed, { message: res.errorMessage ?? "" }),
      });
    }
  }, [locale, s.genericLoadFailed]);

  useEffect(() => {
    void load();
  }, [load]);

  const sync = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<{ status: string; synced: number; templates: WaTemplateView[] }>(
      "/api/v1/admin/inbox/templates",
      locale,
      s.genericSaveFailed,
      { method: "POST", body: JSON.stringify({ action: "sync" }) },
    );
    setBusy(false);
    if (res.ok && res.data) {
      setTemplates(res.data.templates);
      setNotice({
        kind: "ok",
        text: interpolate(s.templatesSynced, { n: res.data.synced }),
      });
    } else {
      setNotice({
        kind: "error",
        text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }),
      });
    }
  };

  const create = async () => {
    if (busy || !name.trim() || !bodyText.trim()) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<{
      template: WaTemplateView;
      submission: { ok: boolean; status?: string; error?: string };
    }>("/api/v1/admin/inbox/templates", locale, s.genericSaveFailed, {
      method: "POST",
      body: JSON.stringify({
        action: "create",
        name: name.trim(),
        language: language.trim() || "bn",
        category,
        bodyText: bodyText.trim(),
      }),
    });
    setBusy(false);
    if (res.ok && res.data) {
      setName("");
      setBodyText("");
      setNotice(
        res.data.submission.ok
          ? { kind: "ok", text: s.templateCreatedPending }
          : {
              kind: "warn",
              text: interpolate(s.templateCreatedLocal, {
                message: res.data.submission.error ?? "",
              }),
            },
      );
      void load();
    } else {
      setNotice({
        kind: "error",
        text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }),
      });
    }
  };

  const statusTone = (status: string) =>
    status === "APPROVED"
      ? ("success" as const)
      : status === "PENDING"
        ? ("warning" as const)
        : status === "REJECTED"
          ? ("danger" as const)
          : ("neutral" as const);

  return (
    <div>
      <p className="mb-3 text-xs text-text-muted">{s.templatesDesc}</p>
      <Notice notice={notice} />
      {!configured ? (
        <p className="mb-3 rounded-xl bg-warning-soft px-3 py-2 text-xs text-text-main">
          {interpolate(s.templatesNotConfigured, { fields: missing.join(", ") })}
        </p>
      ) : null}
      <div className="mb-3">
        <button type="button" className={smallButtonClass} disabled={busy} onClick={() => void sync()}>
          {busy ? s.templatesSyncing : s.templatesSync}
        </button>
      </div>
      {templates === null ? (
        <SkeletonRows rows={3} />
      ) : templates.length === 0 ? (
        <p className="text-xs text-text-muted">{s.templatesEmpty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {templates.map((t) => (
            <li key={t.id} className="py-2.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium text-text-main">{t.name}</span>
                <Badge tone={statusTone(t.status)}>
                  {s.templateStatusLabel}: {t.status}
                </Badge>
                <span className="text-xs text-text-muted">
                  {t.language} · {t.category}
                </span>
              </span>
              <span className="mt-0.5 block whitespace-pre-wrap text-xs text-text-muted">
                {t.bodyText}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-2 border-t border-border pt-4 sm:grid-cols-3">
        <div>
          <label htmlFor="tpl-name" className={labelClass}>{s.templateNameLabel}</label>
          <input id="tpl-name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="tpl-lang" className={labelClass}>{s.templateLangLabel}</label>
          <input id="tpl-lang" className={inputClass} value={language} onChange={(e) => setLanguage(e.target.value)} />
        </div>
        <div>
          <label htmlFor="tpl-cat" className={labelClass}>{s.templateCategoryLabel}</label>
          <select id="tpl-cat" className={inputClass} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="UTILITY">UTILITY</option>
            <option value="MARKETING">MARKETING</option>
            <option value="AUTHENTICATION">AUTHENTICATION</option>
          </select>
        </div>
        <div className="sm:col-span-3">
          <label htmlFor="tpl-body" className={labelClass}>{s.templateBodyLabel}</label>
          <textarea
            id="tpl-body"
            rows={3}
            className={`${inputClass} h-auto`}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
          />
        </div>
      </div>
      <div className="mt-2">
        <Button type="button" size="sm" disabled={busy || !name.trim() || !bodyText.trim()} onClick={() => void create()}>
          {s.templateCreate}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Quick replies editor                                                */
/* ------------------------------------------------------------------ */

interface QrForm {
  id: string | null;
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  sortOrder: string;
  isActive: boolean;
}
const emptyQr: QrForm = {
  id: null, titleBn: "", titleEn: "", bodyBn: "", bodyEn: "", sortOrder: "0", isActive: true,
};

function QuickRepliesPanel({ s, locale }: { s: InboxStrings; locale: Locale }) {
  const [rows, setRows] = useState<QuickReplyView[] | null>(null);
  const [form, setForm] = useState<QrForm>(emptyQr);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await inboxApi<{ quickReplies: QuickReplyView[] }>(
      "/api/v1/admin/inbox/quick-replies?all=1",
      locale,
      s.genericLoadFailed,
    );
    if (res.ok && res.data) setRows(res.data.quickReplies);
    else {
      setRows([]);
      setNotice({ kind: "error", text: interpolate(s.genericLoadFailed, { message: res.errorMessage ?? "" }) });
    }
  }, [locale, s.genericLoadFailed]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const payload = {
      titleBn: form.titleBn.trim(),
      titleEn: form.titleEn.trim(),
      bodyBn: form.bodyBn.trim(),
      bodyEn: form.bodyEn.trim(),
      sortOrder: Number.parseInt(form.sortOrder, 10) || 0,
      isActive: form.isActive,
    };
    const res = form.id
      ? await inboxApi("/api/v1/admin/inbox/quick-replies", locale, s.genericSaveFailed, {
          method: "PATCH",
          body: JSON.stringify({ id: form.id, ...payload }),
        })
      : await inboxApi("/api/v1/admin/inbox/quick-replies", locale, s.genericSaveFailed, {
          method: "POST",
          body: JSON.stringify(payload),
        });
    setBusy(false);
    if (res.ok) {
      setForm(emptyQr);
      setNotice({ kind: "ok", text: s.qrSaved });
      void load();
    } else {
      setNotice({ kind: "error", text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }) });
    }
  };

  const remove = async (row: QuickReplyView) => {
    if (busy || !window.confirm(s.qrConfirmDelete)) return;
    setBusy(true);
    const res = await inboxApi(
      `/api/v1/admin/inbox/quick-replies?id=${encodeURIComponent(row.id)}`,
      locale,
      s.genericSaveFailed,
      { method: "DELETE" },
    );
    setBusy(false);
    if (res.ok) void load();
    else setNotice({ kind: "error", text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }) });
  };

  const field = (
    key: keyof QrForm,
    label: string,
    multiline = false,
  ) => (
    <div>
      <label htmlFor={`qr-${key}`} className={labelClass}>{label}</label>
      {multiline ? (
        <textarea
          id={`qr-${key}`}
          rows={2}
          className={`${inputClass} h-auto`}
          value={String(form[key])}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        />
      ) : (
        <input
          id={`qr-${key}`}
          className={inputClass}
          value={String(form[key])}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        />
      )}
    </div>
  );

  return (
    <div>
      <p className="mb-3 text-xs text-text-muted">{s.qrEditorDesc}</p>
      <Notice notice={notice} />
      {rows === null ? (
        <SkeletonRows rows={3} />
      ) : rows.length === 0 ? (
        <p className="text-xs text-text-muted">{s.quickRepliesEmpty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-text-main">
                  {locale === "bn" ? row.titleBn : row.titleEn}
                </span>
                <span className="block truncate text-xs text-text-muted">
                  {locale === "bn" ? row.resolvedBodyBn : row.resolvedBodyEn}
                </span>
              </span>
              <Badge tone={row.isActive ? "success" : "neutral"}>
                {row.isActive ? s.qrActive : s.qrInactive}
              </Badge>
              <button
                type="button"
                className={smallButtonClass}
                onClick={() =>
                  setForm({
                    id: row.id,
                    titleBn: row.titleBn,
                    titleEn: row.titleEn,
                    bodyBn: row.bodyBn,
                    bodyEn: row.bodyEn,
                    sortOrder: String(row.sortOrder),
                    isActive: row.isActive,
                  })
                }
              >
                {s.qrEdit}
              </button>
              <button type="button" className={smallButtonClass} disabled={busy} onClick={() => void remove(row)}>
                {s.qrDelete}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-2 border-t border-border pt-4 sm:grid-cols-2">
        {field("titleBn", s.qrTitleBn)}
        {field("titleEn", s.qrTitleEn)}
        {field("bodyBn", s.qrBodyBn, true)}
        {field("bodyEn", s.qrBodyEn, true)}
        {field("sortOrder", s.qrSortOrder)}
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-text-main">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={form.isActive}
            onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
          />
          {s.qrActive}
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !form.titleBn.trim() || !form.titleEn.trim() || !form.bodyBn.trim() || !form.bodyEn.trim()}
          onClick={() => void save()}
        >
          {form.id ? s.qrSave : s.qrAdd}
        </Button>
        {form.id ? (
          <button type="button" className={smallButtonClass} onClick={() => setForm(emptyQr)}>
            {s.cancel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Auto-reply rules                                                    */
/* ------------------------------------------------------------------ */

interface RuleForm {
  id: string | null;
  kind: "WELCOME" | "AWAY" | "KEYWORD";
  keywords: string;
  replyBn: string;
  replyEn: string;
  channels: string[];
  startHour: string;
  endHour: string;
  cooldownHours: string;
  isActive: boolean;
}
const emptyRule: RuleForm = {
  id: null, kind: "WELCOME", keywords: "", replyBn: "", replyEn: "",
  channels: [], startHour: "", endHour: "", cooldownHours: "24", isActive: true,
};

function AutoReplyPanel({ s, locale }: { s: InboxStrings; locale: Locale }) {
  const [rules, setRules] = useState<AutoReplyRuleView[] | null>(null);
  const [templates, setTemplates] = useState<Record<string, unknown>[]>([]);
  const [settings, setSettings] = useState<{
    enabled: boolean;
    workingStartHour: number;
    workingEndHour: number;
  } | null>(null);
  const [startHour, setStartHour] = useState("9");
  const [endHour, setEndHour] = useState("21");
  const [form, setForm] = useState<RuleForm>(emptyRule);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await inboxApiMeta<{
      rules: AutoReplyRuleView[];
      templates: Record<string, unknown>[];
    }>("/api/v1/admin/inbox/auto-reply-rules?all=1", locale, s.genericLoadFailed);
    if (res.ok && res.data) {
      setRules(res.data.rules);
      setTemplates(res.data.templates ?? []);
      const metaSettings = res.meta?.settings as
        | { enabled: boolean; workingStartHour: number; workingEndHour: number }
        | undefined;
      if (metaSettings) {
        setSettings(metaSettings);
        setStartHour(String(metaSettings.workingStartHour));
        setEndHour(String(metaSettings.workingEndHour));
      }
    } else {
      setRules([]);
      setNotice({ kind: "error", text: interpolate(s.genericLoadFailed, { message: res.errorMessage ?? "" }) });
    }
  }, [locale, s.genericLoadFailed]);
  useEffect(() => { void load(); }, [load]);

  /** Master toggle + hours via the existing audited settings API. */
  const saveSetting = async (key: string, value: string): Promise<boolean> => {
    const res = await inboxApi("/api/v1/admin/settings", locale, s.genericSaveFailed, {
      method: "POST",
      body: JSON.stringify({
        key,
        value,
        reason: locale === "bn" ? "ইনবক্স অটো-রিপ্লাই সেটিং" : "Inbox auto-reply setting",
      }),
    });
    if (!res.ok) {
      setNotice({
        kind: "error",
        text: interpolate(s.autoSettingsFailed, { message: res.errorMessage ?? "" }),
      });
      return false;
    }
    return true;
  };

  const toggleMaster = async () => {
    if (!settings || busy) return;
    setBusy(true);
    setNotice(null);
    const ok = await saveSetting(
      "f_commerce.auto_reply_enabled",
      settings.enabled ? "false" : "true",
    );
    setBusy(false);
    if (ok) {
      setNotice({ kind: "ok", text: s.autoSettingsSaved });
      void load();
    }
  };

  const saveHours = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const a = await saveSetting("f_commerce.working_start_hour", startHour);
    const b = a ? await saveSetting("f_commerce.working_end_hour", endHour) : false;
    setBusy(false);
    if (a && b) {
      setNotice({ kind: "ok", text: s.autoSettingsSaved });
      void load();
    }
  };

  const saveRule = async (payload: Record<string, unknown>, id: string | null) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const res = id
      ? await inboxApi("/api/v1/admin/inbox/auto-reply-rules", locale, s.genericSaveFailed, {
          method: "PATCH",
          body: JSON.stringify({ id, ...payload }),
        })
      : await inboxApi("/api/v1/admin/inbox/auto-reply-rules", locale, s.genericSaveFailed, {
          method: "POST",
          body: JSON.stringify(payload),
        });
    setBusy(false);
    if (res.ok) {
      setForm(emptyRule);
      setNotice({ kind: "ok", text: s.qrSaved });
      void load();
    } else {
      setNotice({ kind: "error", text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }) });
    }
  };

  const submitForm = () => {
    const hour = (v: string) => (v.trim() === "" ? null : Number.parseInt(v, 10));
    void saveRule(
      {
        kind: form.kind,
        keywords: form.keywords.split(",").map((k) => k.trim()).filter(Boolean),
        replyBn: form.replyBn.trim(),
        replyEn: form.replyEn.trim(),
        channels: form.channels,
        startHour: hour(form.startHour),
        endHour: hour(form.endHour),
        cooldownHours: Number.parseInt(form.cooldownHours, 10) || 0,
        isActive: form.isActive,
      },
      form.id,
    );
  };

  const removeRule = async (rule: AutoReplyRuleView) => {
    if (busy || !window.confirm(s.autoConfirmDelete)) return;
    setBusy(true);
    const res = await inboxApi(
      `/api/v1/admin/inbox/auto-reply-rules?id=${encodeURIComponent(rule.id)}`,
      locale,
      s.genericSaveFailed,
      { method: "DELETE" },
    );
    setBusy(false);
    if (res.ok) void load();
    else setNotice({ kind: "error", text: interpolate(s.genericSaveFailed, { message: res.errorMessage ?? "" }) });
  };

  const kindLabel = (kind: string) =>
    kind === "WELCOME" ? s.autoKindWelcome : kind === "AWAY" ? s.autoKindAway : s.autoKindKeyword;

  return (
    <div>
      <p className="mb-3 text-xs text-text-muted">{s.autoDesc}</p>
      <Notice notice={notice} />

      {settings ? (
        <div className="mb-4 rounded-xl border border-border bg-surface-2/40 p-3">
          <p className="text-sm font-medium text-text-main">
            {settings.enabled ? s.autoMasterOn : s.autoMasterOff}
          </p>
          <p className="mt-0.5 text-xs text-text-muted">
            {interpolate(s.autoWorkingHours, {
              start: settings.workingStartHour,
              end: settings.workingEndHour,
            })}
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <button type="button" className={smallButtonClass} disabled={busy} onClick={() => void toggleMaster()}>
              {settings.enabled ? s.autoDisable : s.autoEnable}
            </button>
            <div>
              <label htmlFor="auto-start" className={labelClass}>{s.autoHoursStart}</label>
              <input id="auto-start" type="number" min={0} max={23} className={`${inputClass} w-24`} value={startHour} onChange={(e) => setStartHour(e.target.value)} />
            </div>
            <div>
              <label htmlFor="auto-end" className={labelClass}>{s.autoHoursEnd}</label>
              <input id="auto-end" type="number" min={0} max={23} className={`${inputClass} w-24`} value={endHour} onChange={(e) => setEndHour(e.target.value)} />
            </div>
            <button type="button" className={smallButtonClass} disabled={busy} onClick={() => void saveHours()}>
              {s.autoSettingsSave}
            </button>
            <Link href="/admin/settings" className={`${smallButtonClass} underline`}>
              {s.autoSettingsLink}
            </Link>
          </div>
        </div>
      ) : null}

      {templates.length > 0 ? (
        <div className="mb-4">
          <p className="mb-1.5 text-xs font-semibold text-text-muted">{s.autoTemplatesTitle}</p>
          <div className="flex flex-wrap gap-1.5">
            {templates.map((t, i) => (
              <button
                key={i}
                type="button"
                className={chipClass}
                disabled={busy}
                onClick={() => void saveRule(t, null)}
              >
                + {kindLabel(String(t.kind ?? ""))}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {rules === null ? (
        <SkeletonRows rows={3} />
      ) : rules.length === 0 ? (
        <p className="text-xs text-text-muted">{s.autoEmpty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-2 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-text-main">
                  {kindLabel(rule.kind)}
                  {rule.keywords.length > 0 ? ` · ${rule.keywords.join(", ")}` : ""}
                </span>
                <span className="block truncate text-xs text-text-muted">
                  {locale === "bn" ? rule.replyBn : rule.replyEn}
                </span>
              </span>
              <Badge tone={rule.isActive ? "success" : "neutral"}>
                {rule.isActive ? s.qrActive : s.qrInactive}
              </Badge>
              <button
                type="button"
                className={smallButtonClass}
                onClick={() =>
                  setForm({
                    id: rule.id,
                    kind: rule.kind,
                    keywords: rule.keywords.join(", "),
                    replyBn: rule.replyBn,
                    replyEn: rule.replyEn,
                    channels: rule.channels,
                    startHour: rule.startHour === null ? "" : String(rule.startHour),
                    endHour: rule.endHour === null ? "" : String(rule.endHour),
                    cooldownHours: String(rule.cooldownHours),
                    isActive: rule.isActive,
                  })
                }
              >
                {s.qrEdit}
              </button>
              <button type="button" className={smallButtonClass} disabled={busy} onClick={() => void removeRule(rule)}>
                {s.qrDelete}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-2 border-t border-border pt-4 sm:grid-cols-2">
        <div>
          <label htmlFor="rule-kind" className={labelClass}>{s.autoKindLabel}</label>
          <select
            id="rule-kind"
            className={inputClass}
            value={form.kind}
            onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as RuleForm["kind"] }))}
          >
            <option value="WELCOME">{s.autoKindWelcome}</option>
            <option value="AWAY">{s.autoKindAway}</option>
            <option value="KEYWORD">{s.autoKindKeyword}</option>
          </select>
        </div>
        <div>
          <label htmlFor="rule-keywords" className={labelClass}>{s.autoKeywordsLabel}</label>
          <input id="rule-keywords" className={inputClass} value={form.keywords} onChange={(e) => setForm((f) => ({ ...f, keywords: e.target.value }))} />
        </div>
        <div>
          <label htmlFor="rule-bn" className={labelClass}>{s.autoReplyBn}</label>
          <textarea id="rule-bn" rows={2} className={`${inputClass} h-auto`} value={form.replyBn} onChange={(e) => setForm((f) => ({ ...f, replyBn: e.target.value }))} />
        </div>
        <div>
          <label htmlFor="rule-en" className={labelClass}>{s.autoReplyEn}</label>
          <textarea id="rule-en" rows={2} className={`${inputClass} h-auto`} value={form.replyEn} onChange={(e) => setForm((f) => ({ ...f, replyEn: e.target.value }))} />
        </div>
        <div className="sm:col-span-2">
          <span className={labelClass}>{s.autoChannelsLabel}</span>
          <div className="flex flex-wrap gap-1.5">
            {ALL_CHANNELS.filter((c) => c !== "FACEBOOK_COMMENT").map((c) => {
              const active = form.channels.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={active}
                  className={`${chipClass} ${active ? "border-brand-400 bg-brand-soft font-semibold" : ""}`}
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      channels: active
                        ? f.channels.filter((x) => x !== c)
                        : [...f.channels, c],
                    }))
                  }
                >
                  {channelLabel(c, s)}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <label htmlFor="rule-start" className={labelClass}>{s.autoStartHour}</label>
          <input id="rule-start" type="number" min={0} max={23} className={inputClass} value={form.startHour} onChange={(e) => setForm((f) => ({ ...f, startHour: e.target.value }))} />
        </div>
        <div>
          <label htmlFor="rule-end" className={labelClass}>{s.autoEndHour}</label>
          <input id="rule-end" type="number" min={0} max={23} className={inputClass} value={form.endHour} onChange={(e) => setForm((f) => ({ ...f, endHour: e.target.value }))} />
        </div>
        <div>
          <label htmlFor="rule-cooldown" className={labelClass}>{s.autoCooldownLabel}</label>
          <input id="rule-cooldown" type="number" min={0} max={720} className={inputClass} value={form.cooldownHours} onChange={(e) => setForm((f) => ({ ...f, cooldownHours: e.target.value }))} />
        </div>
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-text-main">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={form.isActive}
            onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
          />
          {s.qrActive}
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !form.replyBn.trim() || !form.replyEn.trim() || (form.kind === "KEYWORD" && !form.keywords.trim())}
          onClick={submitForm}
        >
          {form.id ? s.qrSave : s.autoAdd}
        </Button>
        {form.id ? (
          <button type="button" className={smallButtonClass} onClick={() => setForm(emptyRule)}>
            {s.cancel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default function ManagementPanels({
  s,
  locale,
}: {
  s: InboxStrings;
  locale: Locale;
}) {
  const [tab, setTab] = useState<Tab>("templates");
  const tabs: { id: Tab; label: string }[] = [
    { id: "templates", label: s.manageTemplates },
    { id: "quick", label: s.manageQuickReplies },
    { id: "auto", label: s.manageAutoReply },
  ];
  return (
    <Card>
      <h2 className="mb-3 font-display text-base font-semibold text-text-main">
        {s.manageTitle}
      </h2>
      <div
        className="mb-4 inline-flex max-w-full overflow-x-auto rounded-xl border border-border bg-surface-2/60 p-1"
        role="tablist"
        aria-label={s.manageTitle}
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-[44px] shrink-0 rounded-lg px-3.5 text-sm font-medium transition duration-fast focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
              tab === t.id
                ? "bg-card font-semibold text-text-main shadow-xs"
                : "text-text-muted hover:text-text-main"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "templates" ? <TemplatesPanel s={s} locale={locale} /> : null}
      {tab === "quick" ? <QuickRepliesPanel s={s} locale={locale} /> : null}
      {tab === "auto" ? <AutoReplyPanel s={s} locale={locale} /> : null}
    </Card>
  );
}
