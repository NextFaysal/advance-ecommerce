"use client";

/**
 * Per-conversation meta (W4/W6/W7): tags editor, customer link state
 * + link-by-phone, follow-up display/set/clear/send-nudge. All writes
 * go through the existing conversation routes; server results replace
 * local state (never optimistic-fake).
 */
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { formatDisplayDateTime } from "@/lib/format-date";
import { interpolate, type Locale } from "@/i18n/locale";
import type { InboxStrings } from "./strings";
import {
  inboxApi,
  inputClass,
  labelClass,
  smallButtonClass,
  windowState,
} from "./inbox-shared";
import type { ConversationView } from "@/inbox/types";

export default function ConversationMeta({
  conversation,
  s,
  locale,
  onConversationPatch,
  onThreadRefresh,
}: {
  conversation: ConversationView;
  s: InboxStrings;
  locale: Locale;
  onConversationPatch: (patch: Partial<ConversationView>) => void;
  onThreadRefresh: () => void;
}) {
  const base = `/api/v1/admin/inbox/conversations/${conversation.id}`;
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  /* ---- tags ---- */
  const [tags, setTags] = useState<string[]>(conversation.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  useEffect(() => {
    setTags(conversation.tags ?? []);
  }, [conversation.id, conversation.tags]);

  const saveTags = async (next: string[]) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<{ conversationId: string; tags: string[] }>(
      `${base}/tags`,
      locale,
      s.genericSaveFailed,
      { method: "POST", body: JSON.stringify({ tags: next }) },
    );
    setBusy(false);
    if (res.ok && res.data) {
      setTags(res.data.tags);
      onConversationPatch({ tags: res.data.tags });
      setNotice({ kind: "ok", text: s.tagsSaved });
    } else {
      setNotice({
        kind: "error",
        text: interpolate(s.tagsFailed, { message: res.errorMessage ?? "" }),
      });
    }
  };
  const addTag = () => {
    const tag = tagDraft.trim().toLowerCase();
    if (!tag || tags.includes(tag)) {
      setTagDraft("");
      return;
    }
    setTagDraft("");
    void saveTags([...tags, tag]);
  };

  /* ---- customer link ---- */
  const [linkPhone, setLinkPhone] = useState("");
  const linkCustomer = async () => {
    if (!linkPhone.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<{
      customerId: string;
      customerName: string;
      phoneMasked: string;
    }>(`${base}/link-customer`, locale, s.genericSaveFailed, {
      method: "POST",
      body: JSON.stringify({ phone: linkPhone.trim() }),
    });
    setBusy(false);
    if (res.ok && res.data) {
      onConversationPatch({
        customerId: res.data.customerId,
        phoneMasked: res.data.phoneMasked,
      });
      setLinkPhone("");
      setNotice({
        kind: "ok",
        text: interpolate(s.linkDone, {
          name: res.data.customerName,
          phone: res.data.phoneMasked,
        }),
      });
    } else {
      setNotice({
        kind: "error",
        text: interpolate(s.linkFailed, { message: res.errorMessage ?? "" }),
      });
    }
  };

  /* ---- follow-up ---- */
  const [followUpAt, setFollowUpAt] = useState<string | null>(
    conversation.followUpAt ?? null,
  );
  const [customAt, setCustomAt] = useState("");
  const [nudgeBody, setNudgeBody] = useState("");
  useEffect(() => {
    setFollowUpAt(conversation.followUpAt ?? null);
  }, [conversation.id, conversation.followUpAt]);

  const followUpAction = async (body: Record<string, unknown>, okText: string) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<{ status?: string; followUpAt?: string | null }>(
      `${base}/follow-up`,
      locale,
      s.genericSaveFailed,
      { method: "POST", body: JSON.stringify(body) },
    );
    setBusy(false);
    if (res.ok && res.data) {
      if ("followUpAt" in res.data) {
        setFollowUpAt(res.data.followUpAt ?? null);
        onConversationPatch({ followUpAt: res.data.followUpAt ?? null });
      }
      setNotice({ kind: "ok", text: okText });
      if (body.action === "send-nudge") onThreadRefresh();
    } else {
      setNotice({
        kind: "error",
        text: interpolate(s.followUpFailed, { message: res.errorMessage ?? "" }),
      });
    }
  };

  const win = windowState(conversation.lastInboundAt);
  const followUpDue =
    followUpAt !== null && Date.parse(followUpAt) <= Date.now();

  return (
    <div className="mt-4 space-y-5 border-t border-border pt-4">
      {notice ? (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={`rounded-xl px-3 py-2 text-xs ${
            notice.kind === "ok"
              ? "bg-success-soft text-text-main"
              : "bg-danger-soft text-danger"
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      {/* 24h window indicator */}
      <p className="text-xs text-text-muted" role="status">
        {win.state === "open" && win.expiresAt
          ? interpolate(s.windowOpen, {
              when: formatDisplayDateTime(win.expiresAt, locale, { variant: "compact" }),
            })
          : win.state === "closed"
            ? s.windowClosed
            : s.windowUnknown}
      </p>

      {/* Customer link */}
      <div>
        <p className="text-xs font-medium text-text-main">
          {conversation.customerId
            ? interpolate(s.customerLinked, { id: conversation.customerId })
            : s.customerNotLinked}
        </p>
        <div className="mt-1.5 flex flex-wrap items-end gap-2">
          <div className="min-w-[180px] flex-1">
            <label htmlFor="inbox-link-phone" className={labelClass}>
              {s.linkByPhoneLabel}
            </label>
            <input
              id="inbox-link-phone"
              className={inputClass}
              placeholder={s.linkByPhonePh}
              value={linkPhone}
              onChange={(e) => setLinkPhone(e.target.value)}
              inputMode="tel"
            />
          </div>
          <button
            type="button"
            className={smallButtonClass}
            disabled={busy || !linkPhone.trim()}
            onClick={() => void linkCustomer()}
          >
            {s.linkButton}
          </button>
        </div>
      </div>

      {/* Tags */}
      <div>
        <span className={labelClass}>{s.tagsLabel}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((tag) => (
            <span key={tag} className="inline-flex items-center gap-1">
              <Badge tone="neutral">{tag}</Badge>
              <button
                type="button"
                aria-label={interpolate(s.tagRemove, { tag })}
                disabled={busy}
                onClick={() => void saveTags(tags.filter((t) => t !== tag))}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-text-muted transition hover:bg-surface-2 hover:text-danger disabled:opacity-50"
              >
                ✕
              </button>
            </span>
          ))}
          <input
            aria-label={s.tagsAddPh}
            className="min-h-[44px] w-44 rounded-[10px] border border-border bg-card px-3 py-2 text-sm text-text-main outline-none focus:border-brand-500"
            placeholder={s.tagsAddPh}
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
          />
          <button
            type="button"
            className={smallButtonClass}
            disabled={busy || !tagDraft.trim()}
            onClick={addTag}
          >
            {s.tagsSave}
          </button>
        </div>
      </div>

      {/* Follow-up */}
      <div>
        <span className={labelClass}>{s.followUpTitle}</span>
        <p className={`text-xs ${followUpDue ? "font-semibold text-warning-solid" : "text-text-muted"}`}>
          {followUpAt
            ? interpolate(followUpDue ? s.followUpDue : s.followUpScheduled, {
                when: formatDisplayDateTime(followUpAt, locale, { variant: "compact" }),
              })
            : s.followUpNone}
        </p>
        <div className="mt-1.5 flex flex-wrap items-end gap-2">
          <button
            type="button"
            className={smallButtonClass}
            disabled={busy}
            onClick={() =>
              void followUpAction({ action: "set", hours: 24 }, s.followUpDone)
            }
          >
            {s.followUpSet24}
          </button>
          <div>
            <label htmlFor="inbox-followup-at" className={labelClass}>
              {s.followUpSetCustom}
            </label>
            <input
              id="inbox-followup-at"
              type="datetime-local"
              className={inputClass}
              value={customAt}
              onChange={(e) => setCustomAt(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={smallButtonClass}
            disabled={busy || !customAt}
            onClick={() =>
              void followUpAction(
                { action: "set", at: new Date(customAt).toISOString() },
                s.followUpDone,
              )
            }
          >
            {s.followUpSetButton}
          </button>
          {followUpAt ? (
            <button
              type="button"
              className={smallButtonClass}
              disabled={busy}
              onClick={() => void followUpAction({ action: "clear" }, s.followUpDone)}
            >
              {s.followUpClear}
            </button>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-[200px] flex-1">
            <label htmlFor="inbox-nudge-body" className={labelClass}>
              {s.followUpNudgeBodyLabel}
            </label>
            <input
              id="inbox-nudge-body"
              className={inputClass}
              value={nudgeBody}
              onChange={(e) => setNudgeBody(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={smallButtonClass}
            disabled={busy}
            onClick={() =>
              void followUpAction(
                {
                  action: "send-nudge",
                  ...(nudgeBody.trim() ? { body: nudgeBody.trim() } : {}),
                },
                s.followUpNudgeSent,
              )
            }
          >
            {s.followUpNudge}
          </button>
        </div>
      </div>
    </div>
  );
}
