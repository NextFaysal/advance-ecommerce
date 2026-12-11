"use client";

/**
 * Campaign manager — CRM W5 real bulk messaging.
 *
 * Create: channel (SMS/email/WhatsApp/push) × audience (all
 * consented / saved segment / newsletter-matched) with a LIVE reach
 * count from POST /campaigns/preview (same consent classification
 * the engine records), message editor with {{name}}/{{store}},
 * char + SMS-segment counter (GSM vs Bangla Unicode) and cost
 * estimate, schedule or send-now with a confirm showing the
 * recipient count. List: real status/counters (partial labelled),
 * send/continue + retry-failed, per-recipient detail (masked).
 * Test-send to the admin's own phone/email. Permissions are
 * enforced server-side (marketing.bulk_send to create/send); a
 * 403 surfaces as an honest error, never a fake success.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Money } from "@/components/ui/money";
import type { Campaign } from "@/marketing/campaign";
import {
  estimateSmsCost,
  renderMessageVariables,
  smsOptOutText,
} from "@/marketing/campaign-cost";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { MARKETING_STRINGS, type MarketingStrings } from "./strings";
import { apiErrorText } from "@/admin/api-error";

type Channel = "sms" | "email" | "whatsapp" | "push";
type AudienceKind = "all-consented" | "segment" | "newsletter";

interface CampaignRow extends Omit<Campaign, "status" | "recipientCount"> {
  status: string;
  totalRecipients: number;
  segmentId: string | null;
  createdAt: string;
}

interface ProviderState {
  configured: boolean;
  reason: string | null;
}

interface WaTemplate {
  name: string;
  language: string;
  category: string;
  status: string;
  variableCount: number;
  bodyText: string;
}

interface RecipientRow {
  id: string;
  customerName: string | null;
  destinationMasked: string;
  status: string;
  providerRef: string | null;
  error: string | null;
  sentAt: string | null;
}

const inputClass =
  "mt-1 min-h-[44px] w-full rounded-xl border border-border bg-card px-3 py-2 text-text-main";

function dhakaLocalToIso(local: string): string {
  return new Date(`${local}:00+06:00`).toISOString();
}

function formatDhaka(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    timeZone: "Asia/Dhaka",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

function statusBadge(
  s: MarketingStrings,
  row: { status: string; partial: boolean },
): { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" } {
  if (row.partial) return { label: s.campaignStatusPartial, tone: "warning" };
  switch (row.status) {
    case "SCHEDULED":
      return { label: s.campaignStatusScheduled, tone: "info" };
    case "SENDING":
      return { label: s.campaignStatusSending, tone: "info" };
    case "SENT":
    case "COMPLETED":
      return { label: s.campaignStatusSent, tone: "success" };
    case "FAILED":
      return { label: s.campaignStatusFailed, tone: "danger" };
    default:
      return { label: s.campaignStatusDraft, tone: "warning" };
  }
}

async function apiJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T | null; error?: { message?: string } }> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { message?: string };
  };
  return { ok: res.ok, status: res.status, data: body.data ?? null, error: body.error };
}

export default function CampaignManager({
  initialCampaigns,
  dbReady,
}: {
  initialCampaigns: Campaign[];
  dbReady: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MARKETING_STRINGS);
  const [campaigns, setCampaigns] = useState<CampaignRow[]>(
    initialCampaigns.map((c) => ({
      ...c,
      status: c.status.toUpperCase(),
      totalRecipients: c.recipientCount,
      segmentId: null,
      createdAt: "",
    })),
  );
  const [providers, setProviders] = useState<Record<Channel, ProviderState> | null>(null);
  const [segments, setSegments] = useState<Array<{ id: string; name: string }>>([]);
  const [waTemplates, setWaTemplates] = useState<WaTemplate[]>([]);

  const [channel, setChannel] = useState<Channel>("sms");
  const [audienceKind, setAudienceKind] = useState<AudienceKind>("all-consented");
  const [segmentId, setSegmentId] = useState("");
  const [subject, setSubject] = useState("");
  const [waMode, setWaMode] = useState<"template" | "free">("template");
  const [waTemplate, setWaTemplate] = useState("");
  const [messageText, setMessageText] = useState("");
  const [pricePerSegment, setPricePerSegment] = useState("");
  const [scheduledLocal, setScheduledLocal] = useState("");
  const [reach, setReach] = useState<{
    audience: number;
    reachable: number;
    sampleName: string | null;
    storeName: string;
  } | null>(null);
  const [reachLoading, setReachLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ id: string; recipients: RecipientRow[] } | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testEmail, setTestEmail] = useState("");
  const reachSeq = useRef(0);

  const audience = useMemo(
    () =>
      audienceKind === "segment"
        ? segmentId
          ? { kind: "segment" as const, segmentId }
          : null
        : { kind: audienceKind },
    [audienceKind, segmentId],
  );

  const refresh = useCallback(async () => {
    const res = await apiJson<{
      campaigns: CampaignRow[];
      providers: Record<Channel, ProviderState>;
      segments: Array<{ id: string; name: string }>;
      waTemplates: WaTemplate[];
    }>("/api/v1/admin/campaigns");
    if (res.ok && res.data) {
      setCampaigns(res.data.campaigns);
      setProviders(res.data.providers);
      setSegments(res.data.segments);
      setWaTemplates(res.data.waTemplates);
    }
  }, []);

  useEffect(() => {
    if (dbReady) void refresh();
  }, [dbReady, refresh]);

  // Live reach count (debounced) — same classification as create.
  useEffect(() => {
    if (!audience) {
      setReach(null);
      return;
    }
    const seq = ++reachSeq.current;
    setReachLoading(true);
    const timer = setTimeout(() => {
      void apiJson<{
        audienceCount: number;
        reachableCount: number;
        sampleName: string | null;
        storeName: string;
      }>(
        "/api/v1/admin/campaigns/preview",
        { method: "POST", body: JSON.stringify({ channel, audience }) },
      ).then((res) => {
        if (reachSeq.current !== seq) return;
        setReachLoading(false);
        setReach(
          res.ok && res.data
            ? {
                audience: res.data.audienceCount,
                reachable: res.data.reachableCount,
                sampleName: res.data.sampleName,
                storeName: res.data.storeName,
              }
            : null,
        );
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [channel, audience]);

  const rate = Number.parseInt(pricePerSegment, 10);
  const smsEstimate = useMemo(
    () =>
      estimateSmsCost({
        messageText,
        recipientCount: reach?.reachable ?? 0,
        pricePerSegmentPoisha: Number.isFinite(rate) && rate > 0 ? rate : null,
      }),
    [messageText, reach, rate],
  );

  const approvedTemplates = waTemplates.filter((t) => t.status === "APPROVED");
  const selectedTemplate = approvedTemplates.find(
    (t) => `${t.name}@${t.language}` === waTemplate,
  );

  // Live message preview — mirrors dispatch rendering exactly
  // (bulk-send): {{name}}/{{store}} per recipient, subject/title
  // fall back to the store name, SMS/email get an unsubscribe
  // footer, WhatsApp template {{1}}=name / {{2+}}=store.
  const previewName = reach?.sampleName ?? s.campaignPreviewSampleName;
  const previewStore =
    reach?.storeName || (locale === "en" ? "My Store" : "আমার দোকান");
  const previewVars = { name: previewName, store: previewStore };
  const isWaTemplate = channel === "whatsapp" && waMode === "template";
  const previewBody = isWaTemplate
    ? (selectedTemplate?.bodyText ?? "").replace(
        /\{\{\s*(\d+)\s*\}\}/g,
        (_m, n: string) => (n === "1" ? previewName : previewStore),
      )
    : renderMessageVariables(messageText, previewVars);
  const previewHeading =
    channel === "email" || channel === "push"
      ? renderMessageVariables(subject, previewVars).trim() || previewStore
      : null;

  function channelLabel(c: Channel): string {
    return c === "sms"
      ? s.campaignChannelSms
      : c === "email"
        ? s.campaignChannelEmail
        : c === "whatsapp"
          ? s.campaignChannelWhatsapp
          : s.campaignChannelPush;
  }

  async function handleCreate(sendNow: boolean) {
    if (!audience) return;
    if (sendNow) {
      const ok = window.confirm(
        interpolate(s.campaignConfirmSend, {
          count: reach?.reachable ?? 0,
          channel: channelLabel(channel),
        }),
      );
      if (!ok) return;
    }
    setBusy("create");
    setStatus(null);
    const templateRef =
      channel === "email" || channel === "push"
        ? subject.trim() || null
        : channel === "whatsapp" && waMode === "template"
          ? (selectedTemplate?.name ?? null)
          : null;
    const res = await apiJson<{
      campaign: CampaignRow;
      preview: { reachableCount: number; audienceCount: number };
      dispatch: {
        attempted: number;
        providerConfigured: boolean | null;
        providerReason: string | null;
      } | null;
    }>("/api/v1/admin/campaigns", {
      method: "POST",
      body: JSON.stringify({
        channel,
        audience,
        messageText:
          channel === "whatsapp" && waMode === "template"
            ? (selectedTemplate?.bodyText ?? messageText)
            : messageText,
        templateRef,
        templateLanguage:
          channel === "whatsapp" && waMode === "template"
            ? (selectedTemplate?.language ?? "bn")
            : null,
        pricePerSegmentPoisha:
          channel === "sms" && Number.isFinite(rate) && rate > 0 ? rate : null,
        scheduledAt: scheduledLocal ? dhakaLocalToIso(scheduledLocal) : null,
        sendNow,
      }),
    });
    setBusy(null);
    if (!res.ok || !res.data) {
      setStatus(
        apiErrorText(res.error, locale, interpolate(s.campaignActionFailed, { status: res.status })),
      );
      return;
    }
    const skipped = res.data.preview.audienceCount - res.data.preview.reachableCount;
    let line = interpolate(s.campaignCreatedQueued, {
      reachable: res.data.preview.reachableCount,
      skipped,
    });
    if (res.data.dispatch) {
      line +=
        " " +
        interpolate(s.campaignDispatchLine, {
          attempted: res.data.dispatch.attempted,
          sent: res.data.campaign.sentCount,
          failed: res.data.campaign.failedCount,
          queued: res.data.campaign.queuedCount,
        });
      if (res.data.dispatch.providerConfigured === false) {
        line +=
          " " +
          interpolate(s.campaignProviderMissing, {
            reason: res.data.dispatch.providerReason ?? "",
          });
      }
    }
    setStatus(line);
    await refresh();
  }

  async function handleAction(id: string, action: "send" | "retry-failed") {
    setBusy(`${action}:${id}`);
    setStatus(null);
    const res = await apiJson<{
      campaign: CampaignRow;
      attempted: number;
      providerConfigured: boolean | null;
      providerReason: string | null;
    }>(`/api/v1/admin/campaigns/${id}/${action}`, { method: "POST", body: "{}" });
    setBusy(null);
    if (!res.ok || !res.data) {
      setStatus(
        apiErrorText(res.error, locale, interpolate(s.campaignActionFailed, { status: res.status })),
      );
      return;
    }
    let line = interpolate(s.campaignDispatchLine, {
      attempted: res.data.attempted,
      sent: res.data.campaign.sentCount,
      failed: res.data.campaign.failedCount,
      queued: res.data.campaign.queuedCount,
    });
    if (res.data.providerConfigured === false) {
      line +=
        " " +
        interpolate(s.campaignProviderMissing, { reason: res.data.providerReason ?? "" });
    }
    setStatus(line);
    await refresh();
    if (detail?.id === id) await loadDetail(id);
  }

  async function loadDetail(id: string) {
    const res = await apiJson<{ recipients: RecipientRow[] }>(
      `/api/v1/admin/campaigns/${id}?limit=200`,
    );
    if (res.ok && res.data) setDetail({ id, recipients: res.data.recipients });
  }

  async function handleTestSend() {
    setBusy("test");
    setStatus(null);
    const res = await apiJson<{
      result: { ok: boolean; providerRef?: string; error?: string };
    }>("/api/v1/admin/campaigns/test-send", {
      method: "POST",
      body: JSON.stringify({
        channel,
        phone: testPhone.trim() || null,
        email: testEmail.trim() || null,
        messageText:
          channel === "whatsapp" && waMode === "template"
            ? (selectedTemplate?.bodyText ?? messageText)
            : messageText,
        templateRef:
          channel === "email" || channel === "push"
            ? subject.trim() || null
            : channel === "whatsapp" && waMode === "template"
              ? (selectedTemplate?.name ?? null)
              : null,
        templateLanguage:
          channel === "whatsapp" && waMode === "template"
            ? (selectedTemplate?.language ?? "bn")
            : null,
      }),
    });
    setBusy(null);
    if (!res.ok || !res.data) {
      setStatus(
        apiErrorText(res.error, locale, interpolate(s.campaignActionFailed, { status: res.status })),
      );
      return;
    }
    setStatus(
      res.data.result.ok
        ? interpolate(s.campaignTestOk, { ref: res.data.result.providerRef ?? "" })
        : interpolate(s.campaignTestFail, { error: res.data.result.error ?? "" }),
    );
  }

  if (!dbReady) {
    return (
      <Card>
        <h3 className="font-semibold text-text-main">{s.campaignDbTitle}</h3>
        <p className="mt-1 text-sm text-text-muted">{s.campaignDbText}</p>
      </Card>
    );
  }

  const provider = providers?.[channel];

  return (
    <div>
      <p className="mb-3 text-xs text-text-muted">{s.campaignCaption}</p>
      <div className="space-y-3">
        {campaigns.map((c) => {
          const meta = statusBadge(s, c);
          const canSend =
            c.queuedCount > 0 || c.status === "DRAFT" || c.status === "SCHEDULED";
          return (
            <div
              key={c.id}
              className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-text-main">
                  {channelLabel(c.channel as Channel)}
                </span>
                <Badge tone={meta.tone}>{meta.label}</Badge>
                <span className="text-xs text-text-muted">{c.segmentRef}</span>
                {c.scheduledAt ? (
                  <span className="text-xs text-text-muted">
                    {formatDhaka(c.scheduledAt, locale)}
                  </span>
                ) : null}
                <span className="tnum ml-auto text-xs text-text-muted">
                  {c.totalRecipients} · {c.sentCount}/{c.failedCount}/{c.skippedCount}
                  {c.queuedCount > 0
                    ? ` · ${interpolate(s.campaignQueuedWord, { count: c.queuedCount })}`
                    : ""}
                  {c.costEstimatePoisha !== null ? (
                    <>
                      {" · "}
                      <Money poisha={c.costEstimatePoisha} />
                    </>
                  ) : null}
                </span>
              </div>
              {c.messageText ? (
                <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-text-muted">
                  {c.messageText}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                {canSend ? (
                  <Button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleAction(c.id, "send")}
                  >
                    {s.campaignSendBtn}
                  </Button>
                ) : null}
                {c.failedCount > 0 && c.status !== "SENDING" ? (
                  <Button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleAction(c.id, "retry-failed")}
                  >
                    {s.campaignRetryBtn}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    detail?.id === c.id ? setDetail(null) : void loadDetail(c.id)
                  }
                >
                  {s.campaignDetailBtn}
                </Button>
              </div>
              {detail?.id === c.id ? (
                <div className="mt-3 max-h-72 overflow-auto">
                  <p className="mb-1 text-xs font-semibold text-text-muted">
                    {s.campaignDetailTitle}
                  </p>
                  <ul className="space-y-0.5 text-xs text-text-muted">
                    {detail.recipients.map((r) => (
                      <li key={r.id} className="flex flex-wrap gap-x-2">
                        <span className="font-medium text-text-main">
                          {r.customerName ?? "—"}
                        </span>
                        <span className="tnum">{r.destinationMasked}</span>
                        <span>{r.status}</span>
                        {r.error ? <span className="text-danger">{r.error}</span> : null}
                        {r.providerRef ? <span>({r.providerRef})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          );
        })}
        {campaigns.length === 0 ? (
          <p className="text-sm text-text-muted">{s.campaignEmpty}</p>
        ) : null}
      </div>

      <Card className="mt-6">
        <h3 className="mb-1 font-semibold text-text-main">{s.campaignFormTitle}</h3>
        <p className="mb-4 text-xs text-text-muted">{s.campaignFormIntro}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            {s.campaignChannelLabel}
            <select
              className={inputClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value as Channel)}
            >
              <option value="sms">{s.campaignChannelSms}</option>
              <option value="email">{s.campaignChannelEmail}</option>
              <option value="whatsapp">{s.campaignChannelWhatsapp}</option>
              <option value="push">{s.campaignChannelPush}</option>
            </select>
          </label>
          <label className="text-sm">
            {s.campaignAudienceLabel}
            <select
              className={inputClass}
              value={audienceKind}
              onChange={(e) => setAudienceKind(e.target.value as AudienceKind)}
            >
              <option value="all-consented">{s.campaignAudienceAll}</option>
              <option value="segment">{s.campaignAudienceSegment}</option>
              <option value="newsletter">{s.campaignAudienceNewsletter}</option>
            </select>
          </label>
          {audienceKind === "segment" ? (
            <label className="text-sm sm:col-span-2">
              {s.campaignSegmentPick}
              <select
                className={inputClass}
                value={segmentId}
                onChange={(e) => setSegmentId(e.target.value)}
              >
                <option value="">—</option>
                {segments.map((seg) => (
                  <option key={seg.id} value={seg.id}>
                    {seg.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <p className="text-sm text-text-muted sm:col-span-2" role="status">
            {reachLoading
              ? s.campaignReachLoading
              : reach
                ? interpolate(s.campaignReachLine, {
                    audience: reach.audience,
                    reachable: reach.reachable,
                    skipped: reach.audience - reach.reachable,
                  })
                : "—"}
            {provider
              ? ` · ${provider.configured ? s.campaignProviderReady : s.campaignProviderNotReady}`
              : ""}
          </p>

          {channel === "email" || channel === "push" ? (
            <label className="text-sm sm:col-span-2">
              {channel === "email" ? s.campaignSubjectLabel : s.campaignPushTitleLabel}
              <input
                className={inputClass}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={300}
              />
            </label>
          ) : null}

          {channel === "whatsapp" ? (
            <>
              <label className="text-sm sm:col-span-2">
                {s.campaignWaModeLabel}
                <select
                  className={inputClass}
                  value={waMode}
                  onChange={(e) => setWaMode(e.target.value as "template" | "free")}
                >
                  <option value="template">{s.campaignWaTemplateMode}</option>
                  <option value="free">{s.campaignWaFreeMode}</option>
                </select>
              </label>
              {waMode === "template" ? (
                <label className="text-sm sm:col-span-2">
                  {s.campaignWaTemplatePick}
                  <select
                    className={inputClass}
                    value={waTemplate}
                    onChange={(e) => setWaTemplate(e.target.value)}
                  >
                    <option value="">—</option>
                    {approvedTemplates.map((t) => (
                      <option key={`${t.name}@${t.language}`} value={`${t.name}@${t.language}`}>
                        {t.name} ({t.language}) · {t.category}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-xs text-text-muted">
                    {approvedTemplates.length === 0
                      ? s.campaignWaNoTemplate
                      : s.campaignWaTemplateVars}
                  </span>
                  {selectedTemplate ? (
                    <span className="mt-1 block whitespace-pre-wrap rounded-xl bg-surface-2 px-3 py-2 text-xs text-text-muted">
                      {selectedTemplate.bodyText}
                    </span>
                  ) : null}
                </label>
              ) : null}
            </>
          ) : null}

          {!(channel === "whatsapp" && waMode === "template") ? (
            <label className="text-sm sm:col-span-2">
              {s.campaignMessageLabel}
              <textarea
                className={inputClass}
                rows={3}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                maxLength={4000}
              />
              <span className="mt-1 block text-xs text-text-muted">
                {s.campaignMessageHint}
              </span>
            </label>
          ) : null}

          <div
            className="rounded-2xl border border-border/60 bg-surface-2/50 p-4 sm:col-span-2"
            aria-live="polite"
          >
            <p className="text-sm font-semibold text-text-main">
              {s.campaignPreviewTitle}
              <span className="ml-2 font-normal text-text-muted">
                {channelLabel(channel)}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-text-muted">
              {reach?.sampleName
                ? interpolate(s.campaignPreviewWithCustomer, {
                    name: reach.sampleName,
                  })
                : s.campaignPreviewWithSample}
            </p>
            <div className="mt-3 max-w-md rounded-2xl rounded-tl-md border border-border/60 bg-card px-4 py-3 shadow-xs">
              {previewHeading !== null ? (
                <p className="mb-1 break-words font-semibold text-text-main">
                  {previewHeading}
                </p>
              ) : null}
              {previewBody.trim() ? (
                <p className="whitespace-pre-wrap break-words text-sm text-text-main">
                  {previewBody}
                  {channel === "sms" ? (
                    <>
                      {"\n"}
                      {smsOptOutText(locale, s.campaignPreviewUnsubscribeLink)}
                    </>
                  ) : null}
                  {channel === "email" ? (
                    <span className="text-text-muted">
                      {"\n\n—\n"}
                      {interpolate(s.campaignPreviewEmailFooter, {
                        link: s.campaignPreviewUnsubscribeLink,
                      })}
                    </span>
                  ) : null}
                </p>
              ) : (
                <p className="text-sm text-text-muted">
                  {isWaTemplate
                    ? s.campaignPreviewNoTemplate
                    : s.campaignPreviewEmpty}
                </p>
              )}
            </div>
            {channel === "whatsapp" ? (
              <p className="mt-2 text-xs text-text-muted">
                {isWaTemplate
                  ? s.campaignPreviewWaTemplateNote
                  : s.campaignPreviewWaFreeNote}
              </p>
            ) : null}
          </div>

          {channel === "sms" ? (
            <>
              <p className="text-sm text-text-muted sm:col-span-2">
                {interpolate(s.campaignCharsLine, {
                  chars: messageText.length,
                  segments: smsEstimate.segmentsPerMessage,
                  encoding: smsEstimate.isUnicode ? "Unicode" : "GSM",
                  total: smsEstimate.totalSegments,
                })}
                {" · "}
                {s.campaignEstimatePrefix}{" "}
                {smsEstimate.costEstimatePoisha !== null ? (
                  <Money poisha={smsEstimate.costEstimatePoisha} />
                ) : (
                  s.campaignEstimateCountOnly
                )}
              </p>
              <label className="text-sm">
                {s.campaignPricePerSegmentLabel}
                <input
                  className={inputClass}
                  type="number"
                  min={0}
                  value={pricePerSegment}
                  onChange={(e) => setPricePerSegment(e.target.value)}
                />
              </label>
            </>
          ) : null}

          <label className="text-sm">
            {s.campaignScheduledLabel}
            <input
              className={inputClass}
              type="datetime-local"
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
            />
          </label>

          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button
              type="button"
              disabled={busy !== null || !audience || (reach?.reachable ?? 0) === 0}
              onClick={() => void handleCreate(true)}
            >
              {busy === "create" ? s.campaignCreating : s.campaignSendNow}
            </Button>
            <Button
              type="button"
              disabled={busy !== null || !audience}
              onClick={() => void handleCreate(false)}
            >
              {s.campaignSaveDraft}
            </Button>
          </div>

          <div className="rounded-2xl border border-border/60 bg-surface-2/50 p-4 sm:col-span-2">
            <p className="text-sm font-semibold text-text-main">{s.campaignTestTitle}</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {channel !== "email" ? (
                <label className="text-sm">
                  {s.campaignTestPhone}
                  <input
                    className={inputClass}
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    inputMode="tel"
                    placeholder="01XXXXXXXXX"
                  />
                </label>
              ) : (
                <label className="text-sm">
                  {s.campaignTestEmail}
                  <input
                    className={inputClass}
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    inputMode="email"
                  />
                </label>
              )}
              <div className="flex items-end">
                <Button
                  type="button"
                  disabled={busy !== null || channel === "push"}
                  onClick={() => void handleTestSend()}
                >
                  {s.campaignTestBtn}
                </Button>
              </div>
            </div>
          </div>

          {status ? (
            <p role="status" className="text-sm text-text-muted sm:col-span-2">
              {status}
            </p>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
