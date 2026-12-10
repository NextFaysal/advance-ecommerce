"use client";

// Campaign manager — real DB-backed admin UI (2026-10-25).
// The list arrives from the server page (listCampaignsDb) and creates
// go through POST /api/v1/admin/campaigns, which persists a Campaign
// row with its computed cost estimate. NOTHING IS SENT from here:
// dispatch needs a BullMQ worker + a configured SMS/email provider,
// neither of which exists yet — a created campaign is a record
// (draft, or scheduled when a time is given), and the copy says so.
// The API's answer is shown as-is.
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/table";
import { Money } from "@/components/ui/money";
import type { Campaign, CampaignStatus } from "@/marketing/campaign";
import { estimateCampaignCost } from "@/marketing/campaign-cost";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { MARKETING_STRINGS, type MarketingStrings } from "./strings";
import { apiErrorText } from "@/admin/api-error";

function statusMeta(s: MarketingStrings): Record<CampaignStatus, { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" }> {
  return {
    draft: { label: s.campaignStatusDraft, tone: "warning" },
    scheduled: { label: s.campaignStatusScheduled, tone: "info" },
    sending: { label: s.campaignStatusSending, tone: "info" },
    sent: { label: s.campaignStatusSent, tone: "success" },
    cancelled: { label: s.campaignStatusCancelled, tone: "danger" },
  };
}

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

const inputClass = "mt-1 min-h-[44px] w-full rounded-xl border border-border bg-card px-3 py-2 text-text-main";

export default function CampaignManager({
  initialCampaigns,
  dbReady,
}: {
  initialCampaigns: Campaign[];
  dbReady: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MARKETING_STRINGS);
  const [campaigns, setCampaigns] = useState<Campaign[]>(initialCampaigns);
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  const [segmentRef, setSegmentRef] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [messageText, setMessageText] = useState("");
  const [recipientCount, setRecipientCount] = useState("0");
  const [pricePerSegment, setPricePerSegment] = useState("45");
  const [scheduledLocal, setScheduledLocal] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const recipients = Number.parseInt(recipientCount, 10);
  const rate = Number.parseInt(pricePerSegment, 10);
  const estimate = useMemo(
    () =>
      estimateCampaignCost({
        channel,
        segmentRef: segmentRef || "—",
        templateKey: templateKey || "—",
        messageText,
        recipientCount: Number.isFinite(recipients) ? recipients : 0,
        pricePerSegmentPoisha: Number.isFinite(rate) ? rate : 0,
        scheduledAt: null,
      }),
    [channel, segmentRef, templateKey, messageText, recipients, rate],
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setStatus(null);
    const body = {
      channel,
      segmentRef: segmentRef.trim(),
      templateKey: templateKey.trim(),
      messageText,
      recipientCount: Number.isFinite(recipients) ? recipients : 0,
      pricePerSegmentPoisha: Number.isFinite(rate) ? rate : 0,
      scheduledAt: scheduledLocal ? dhakaLocalToIso(scheduledLocal) : null,
    };
    try {
      const res = await fetch("/api/v1/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        data?: { campaign?: Campaign };
        error?: { message?: string };
      };
      if (!res.ok || !data.data?.campaign) {
        setStatus(apiErrorText(data.error, locale, interpolate(s.failedNothingSaved, { status: res.status })));
        return;
      }
      setCampaigns((prev) => [data.data!.campaign!, ...prev]);
      setStatus(s.campaignRecordedNotSent);
    } catch {
      setStatus(s.networkNothingSaved);
    } finally {
      setSending(false);
    }
  }

  if (!dbReady) {
    return (
      <Card>
        <h3 className="font-semibold text-text-main">{s.campaignDbTitle}</h3>
        <p className="mt-1 text-sm text-text-muted">{s.campaignDbText}</p>
      </Card>
    );
  }

  const rows = campaigns.map((c) => {
    const meta = statusMeta(s)[c.status] ?? statusMeta(s).draft;
    return {
      template: <span className="font-mono">{c.templateKey || "—"}</span>,
      channel: c.channel.toUpperCase(),
      segment: c.segmentRef || "—",
      // recipientCount is echoed by the create response but is NOT a
      // Campaign column — after a reload the repository reports 0, so
      // an unknown count renders as "—", never as a false zero.
      recipients: c.recipientCount > 0 ? <span className="tnum">{c.recipientCount}</span> : "—",
      estimate: c.costEstimatePoisha !== null ? <Money poisha={c.costEstimatePoisha} /> : "—",
      sent: <span className="tnum">{`${c.sentCount} / ${c.deliveredCount} / ${c.failedCount}`}</span>,
      scheduled: c.scheduledAt ? formatDhaka(c.scheduledAt, locale) : "—",
      status: <Badge tone={meta.tone}>{meta.label}</Badge>,
    };
  });

  return (
    <div>
      <DataTable
        caption={s.campaignCaption}
        columns={[
          { key: "template", header: s.campaignColTemplate },
          { key: "channel", header: s.campaignColChannel },
          { key: "segment", header: s.campaignColSegment },
          { key: "recipients", header: s.campaignColRecipients },
          { key: "estimate", header: s.campaignColEstimate },
          { key: "sent", header: s.campaignColSent },
          { key: "scheduled", header: s.campaignColScheduled },
          { key: "status", header: s.campaignColStatus },
        ]}
        rows={rows}
      />
      {campaigns.length === 0 ? (
        <p className="mt-3 text-sm text-text-muted">{s.campaignEmpty}</p>
      ) : null}

      <Card className="mt-6">
        <h3 className="mb-1 font-semibold text-text-main">{s.campaignFormTitle}</h3>
        <p className="mb-4 text-xs text-text-muted">
          {s.campaignFormIntroBefore}
          <strong>{s.campaignFormIntroStrong}</strong>
          {s.campaignFormIntroAfter}
        </p>
        <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            {s.campaignChannelLabel}
            <select
              className={inputClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value as "sms" | "email")}
            >
              <option value="sms">SMS</option>
              <option value="email">{s.campaignEmailOption}</option>
            </select>
          </label>
          <label className="text-sm">
            {s.campaignSegmentLabel}
            <input
              className={inputClass}
              value={segmentRef}
              onChange={(e) => setSegmentRef(e.target.value)}
              placeholder={s.campaignSegmentPlaceholder}
              required
            />
          </label>
          <label className="text-sm">
            {s.campaignTemplateLabel}
            <input
              className={inputClass}
              value={templateKey}
              onChange={(e) => setTemplateKey(e.target.value)}
              placeholder={s.campaignTemplatePlaceholder}
              required
            />
          </label>
          <label className="text-sm">
            {s.campaignScheduledLabel}
            <input
              className={inputClass}
              type="datetime-local"
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
            />
          </label>
          <label className="text-sm sm:col-span-2">
            {s.campaignMessageLabel}
            <textarea
              className={inputClass}
              rows={3}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              maxLength={2000}
              required
            />
          </label>
          <label className="text-sm">
            {s.campaignRecipientsLabel}
            <input
              className={inputClass}
              type="number"
              min={0}
              value={recipientCount}
              onChange={(e) => setRecipientCount(e.target.value)}
            />
          </label>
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
          <p className="text-sm text-text-muted sm:col-span-2">
            {s.campaignEstimatePrefix} <Money poisha={estimate.costEstimatePoisha} />
            {channel === "sms"
              ? interpolate(s.campaignSmsSuffix, { segments: estimate.segmentsPerMessage, encoding: estimate.isUnicode ? "Unicode" : "GSM" })
              : s.campaignEmailSuffix}
          </p>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={sending}>
              {sending ? s.campaignRecording : s.campaignRecordSubmit}
            </Button>
            {status ? (
              <p role="status" className="mt-2 text-sm text-text-muted">
                {status}
              </p>
            ) : null}
          </div>
        </form>
      </Card>
    </div>
  );
}
