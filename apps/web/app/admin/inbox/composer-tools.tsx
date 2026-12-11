"use client";

/**
 * Composer tools (W4–W6 integration): API quick replies (resolvedBody,
 * no hardcoded charges), catalog product picker -> product-card
 * {variantId} only, send-image (public https URL + media picker),
 * payment link (orderId required, copyText when not_sent) and the
 * WhatsApp template sender. Every outcome is reported honestly:
 * queued/not_sent is never rendered as sent.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatBdt } from "@/checkout/pricing";
import { interpolate, type Locale } from "@/i18n/locale";
import { MediaPicker } from "@/media/MediaPicker";
import type { InboxStrings } from "./strings";
import {
  chipClass,
  inboxApi,
  inputClass,
  labelClass,
  smallButtonClass,
  windowState,
  type CatalogItem,
  type QuickReplyView,
  type WaTemplateView,
} from "./inbox-shared";
import type { ConversationView, InboxMessage } from "@/inbox/types";

type Tool = "product" | "image" | "payment" | "template" | null;

interface SendOutcome {
  status?: string;
  sent?: boolean;
  message?: InboxMessage | string;
  copyText?: string;
  warning?: string;
  card?: unknown;
}

export default function ComposerTools({
  conversation,
  s,
  locale,
  knownOrderId,
  onInsertText,
  onMessageSent,
}: {
  conversation: ConversationView;
  s: InboxStrings;
  locale: Locale;
  /** Converted/linked order id when known — prefills payment link. */
  knownOrderId: string | null;
  onInsertText: (text: string) => void;
  onMessageSent: (message: InboxMessage) => void;
}) {
  const [tool, setTool] = useState<Tool>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const base = `/api/v1/admin/inbox/conversations/${conversation.id}`;
  const win = windowState(conversation.lastInboundAt);

  /* ---- quick replies from API ---- */
  const [quickReplies, setQuickReplies] = useState<QuickReplyView[] | null>(null);
  const [qrFailed, setQrFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await inboxApi<{ quickReplies: QuickReplyView[] }>(
        "/api/v1/admin/inbox/quick-replies",
        locale,
        s.quickRepliesFailed,
      );
      if (cancelled) return;
      if (res.ok && res.data) setQuickReplies(res.data.quickReplies);
      else setQrFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [locale, s.quickRepliesFailed]);

  const reportOutcome = useCallback(
    (data: SendOutcome | null, sentText: string, queuedText: string) => {
      if (!data) return;
      if (data.status === "sent" && data.message && typeof data.message === "object") {
        onMessageSent(data.message);
        setNotice({
          kind: "ok",
          text: data.warning ? `${sentText} ${data.warning}` : sentText,
        });
      } else if (data.status === "queued" || data.sent === false) {
        setNotice({ kind: "warn", text: queuedText });
      }
    },
    [onMessageSent],
  );

  /* ---- product picker ---- */
  const [prodQuery, setProdQuery] = useState("");
  const [prodItems, setProdItems] = useState<CatalogItem[]>([]);
  const [prodSearching, setProdSearching] = useState(false);
  const prodTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchProducts = useCallback(
    (q: string) => {
      if (prodTimer.current) clearTimeout(prodTimer.current);
      prodTimer.current = setTimeout(() => {
        void (async () => {
          setProdSearching(true);
          const res = await inboxApi<{ items: CatalogItem[] }>(
            `/api/v1/admin/inbox/catalog-search?q=${encodeURIComponent(q)}`,
            locale,
            s.genericLoadFailed,
          );
          setProdSearching(false);
          if (res.ok && res.data) setProdItems(res.data.items);
          else setNotice({ kind: "error", text: res.errorMessage ?? s.genericLoadFailed });
        })();
      }, 300);
    },
    [locale, s.genericLoadFailed],
  );
  useEffect(() => {
    if (tool === "product") searchProducts(prodQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  const sendProductCard = async (item: CatalogItem) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    // {variantId} ONLY — the server resolves title/price/URL (W6).
    const res = await inboxApi<SendOutcome>(`${base}/product-card`, locale, s.sendFailedFallback, {
      method: "POST",
      body: JSON.stringify({ variantId: item.variantId }),
    });
    setBusy(false);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.errorMessage ?? s.sendFailedFallback });
      return;
    }
    reportOutcome(res.data, s.productSent, s.productQueued);
  };

  /* ---- send image ---- */
  const [imageUrl, setImageUrl] = useState("");
  const [imageCaption, setImageCaption] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const sendImage = async () => {
    const url = imageUrl.trim();
    if (!url || busy) return;
    if (!/^https:\/\//i.test(url)) {
      setNotice({ kind: "error", text: s.imagePublicNote });
      return;
    }
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<SendOutcome>(`${base}/send-image`, locale, s.sendFailedFallback, {
      method: "POST",
      body: JSON.stringify({
        imageUrl: url,
        ...(imageCaption.trim() ? { caption: imageCaption.trim() } : {}),
      }),
    });
    setBusy(false);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.errorMessage ?? s.sendFailedFallback });
      return;
    }
    reportOutcome(res.data, s.imageSent, s.imageQueued);
    if (res.data?.status === "sent") {
      setImageUrl("");
      setImageCaption("");
    }
  };

  /* ---- payment link ---- */
  const [payOrderId, setPayOrderId] = useState(knownOrderId ?? "");
  const [payAmount, setPayAmount] = useState("");
  const [payPurpose, setPayPurpose] = useState("");
  const [copyText, setCopyText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (knownOrderId) setPayOrderId((prev) => prev || knownOrderId);
  }, [knownOrderId]);
  const createPaymentLink = async () => {
    if (busy) return;
    if (!payOrderId.trim()) {
      setNotice({ kind: "warn", text: s.paymentNeedOrder });
      return;
    }
    const amountTaka = Number(payAmount);
    setBusy(true);
    setNotice(null);
    setCopyText(null);
    setCopied(false);
    const res = await inboxApi<SendOutcome>(`${base}/payment-link`, locale, s.sendFailedFallback, {
      method: "POST",
      body: JSON.stringify({
        orderId: payOrderId.trim(),
        ...(payAmount.trim() && Number.isFinite(amountTaka) && amountTaka > 0
          ? { amountPoisha: Math.round(amountTaka * 100) }
          : {}),
        ...(payPurpose.trim() ? { purpose: payPurpose.trim() } : {}),
      }),
    });
    setBusy(false);
    if (!res.ok || !res.data) {
      setNotice({ kind: "error", text: res.errorMessage ?? s.sendFailedFallback });
      return;
    }
    if (res.data.status === "sent" && res.data.message && typeof res.data.message === "object") {
      onMessageSent(res.data.message);
      setNotice({ kind: "ok", text: s.paymentSent });
    } else {
      // not_sent / sent_not_recorded: show copyText, never claim sent.
      setCopyText(res.data.copyText ?? null);
      setNotice({
        kind: "warn",
        text:
          typeof res.data.message === "string" && res.data.status === "sent_not_recorded"
            ? res.data.message
            : s.paymentNotSent,
      });
    }
  };
  const copyPaymentText = async () => {
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
    } catch {
      setNotice({ kind: "error", text: s.paymentCopyFailed });
    }
  };

  /* ---- WhatsApp template ---- */
  const [templates, setTemplates] = useState<WaTemplateView[] | null>(null);
  const [templateKey, setTemplateKey] = useState("");
  const [templateVars, setTemplateVars] = useState<string[]>([]);
  useEffect(() => {
    if (tool !== "template" || templates !== null) return;
    void (async () => {
      const res = await inboxApi<{ templates: WaTemplateView[] }>(
        "/api/v1/admin/inbox/templates",
        locale,
        s.genericLoadFailed,
      );
      if (res.ok && res.data) setTemplates(res.data.templates);
      else {
        setTemplates([]);
        setNotice({ kind: "error", text: res.errorMessage ?? s.genericLoadFailed });
      }
    })();
  }, [tool, templates, locale, s.genericLoadFailed]);
  const approved = (templates ?? []).filter((t) => t.status === "APPROVED");
  const selectedTemplate =
    approved.find((t) => `${t.name}|${t.language}` === templateKey) ?? null;
  const sendTemplate = async () => {
    if (!selectedTemplate || busy) return;
    setBusy(true);
    setNotice(null);
    const res = await inboxApi<SendOutcome>(`${base}/send-template`, locale, s.sendFailedFallback, {
      method: "POST",
      body: JSON.stringify({
        templateName: selectedTemplate.name,
        language: selectedTemplate.language,
        variables: templateVars.slice(0, selectedTemplate.variableCount),
      }),
    });
    setBusy(false);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.errorMessage ?? s.sendFailedFallback });
      return;
    }
    reportOutcome(res.data, s.templateSent, s.sendFailedFallback);
  };

  const tools: { id: Exclude<Tool, null>; label: string }[] = [
    { id: "product", label: s.toolProduct },
    { id: "image", label: s.toolImage },
    { id: "payment", label: s.toolPayment },
    ...(conversation.channel === "WHATSAPP"
      ? [{ id: "template" as const, label: s.toolTemplate }]
      : []),
  ];

  return (
    <div>
      {/* Quick replies — resolved server-side, charges never hardcoded.
          One scrollable row so the composer never grows sideways. */}
      <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
        <span className="shrink-0 text-[11px] font-semibold text-text-muted">
          {s.quickReplyHeading}
        </span>
        {quickReplies === null && !qrFailed ? (
          <span className="text-[11px] text-text-muted">{s.quickRepliesLoading}</span>
        ) : qrFailed ? (
          <span className="text-[11px] text-danger">{s.quickRepliesFailed}</span>
        ) : quickReplies && quickReplies.length === 0 ? (
          <span className="text-[11px] text-text-muted">{s.quickRepliesEmpty}</span>
        ) : (
          (quickReplies ?? []).map((qr) => (
            <button
              key={qr.id}
              type="button"
              className={`${chipClass} shrink-0`}
              title={locale === "bn" ? qr.resolvedBodyBn : qr.resolvedBodyEn}
              onClick={() =>
                onInsertText(locale === "bn" ? qr.resolvedBodyBn : qr.resolvedBodyEn)
              }
            >
              {locale === "bn" ? qr.titleBn : qr.titleEn}
            </button>
          ))
        )}
      </div>

      <div
        className="mb-2.5 flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label={s.composerToolsLabel}
      >
        {tools.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-expanded={tool === t.id}
            onClick={() => setTool((prev) => (prev === t.id ? null : t.id))}
            className={`${chipClass} ${
              tool === t.id ? "border-brand-400 bg-brand-soft font-semibold" : ""
            }`}
          >
            {t.label}
          </button>
        ))}
        {conversation.channel !== "WHATSAPP" ? (
          <span className="text-[11px] text-text-muted">{s.templateNotWhatsApp}</span>
        ) : null}
      </div>

      {notice ? (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={`mb-2.5 rounded-xl px-3 py-2 text-xs ${
            notice.kind === "ok"
              ? "bg-success-soft text-text-main"
              : notice.kind === "warn"
                ? "bg-warning-soft text-text-main"
                : "bg-danger-soft text-danger"
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      {tool === "product" ? (
        <div className="mb-3 rounded-xl border border-border bg-surface-2/40 p-3">
          <label htmlFor="inbox-product-search" className={labelClass}>
            {s.productSearchLabel}
          </label>
          <input
            id="inbox-product-search"
            className={inputClass}
            placeholder={s.productSearchPh}
            value={prodQuery}
            onChange={(e) => {
              setProdQuery(e.target.value);
              searchProducts(e.target.value);
            }}
          />
          {prodSearching ? (
            <p className="mt-2 text-xs text-text-muted">{s.productSearching}</p>
          ) : prodItems.length === 0 ? (
            <p className="mt-2 text-xs text-text-muted">{s.productNone}</p>
          ) : (
            <ul className="mt-2 max-h-72 divide-y divide-border overflow-y-auto">
              {prodItems.map((item) => (
                <li
                  key={item.variantId}
                  className="flex min-h-[44px] flex-wrap items-center gap-2 py-2"
                >
                  {item.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.imageUrl}
                      alt=""
                      className="h-11 w-11 rounded-lg object-cover"
                      loading="lazy"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-main">
                      {item.productTitle}
                      {item.variantTitle ? ` — ${item.variantTitle}` : ""}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {formatBdt(item.pricePoisha)} · {item.sku}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendProductCard(item)}
                    className={smallButtonClass}
                  >
                    {s.productSend}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {tool === "image" ? (
        <div className="mb-3 rounded-xl border border-border bg-surface-2/40 p-3">
          <label htmlFor="inbox-image-url" className={labelClass}>
            {s.imageUrlLabel}
          </label>
          <input
            id="inbox-image-url"
            className={inputClass}
            placeholder={s.imageUrlPh}
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
            inputMode="url"
          />
          <label htmlFor="inbox-image-caption" className={`${labelClass} mt-2`}>
            {s.imageCaptionLabel}
          </label>
          <input
            id="inbox-image-caption"
            className={inputClass}
            value={imageCaption}
            onChange={(e) => setImageCaption(e.target.value)}
          />
          <p className="mt-2 text-xs text-text-muted">{s.imagePublicNote}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={smallButtonClass}
              onClick={() => setPickerOpen(true)}
            >
              {s.imagePickFromLibrary}
            </button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !imageUrl.trim()}
              onClick={() => void sendImage()}
            >
              {busy ? s.sending : s.imageSend}
            </Button>
          </div>
          <MediaPicker
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onSelect={(url) => {
              setImageUrl(url);
              setPickerOpen(false);
              if (!/^https:\/\//i.test(url)) {
                setNotice({ kind: "warn", text: s.imagePublicNote });
              }
            }}
          />
        </div>
      ) : null}

      {tool === "payment" ? (
        <div className="mb-3 rounded-xl border border-border bg-surface-2/40 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="inbox-pay-order" className={labelClass}>
                {s.paymentOrderLabel}
              </label>
              <input
                id="inbox-pay-order"
                className={inputClass}
                placeholder={s.paymentOrderPh}
                value={payOrderId}
                onChange={(e) => setPayOrderId(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="inbox-pay-amount" className={labelClass}>
                {s.paymentAmountLabel}
              </label>
              <input
                id="inbox-pay-amount"
                className={inputClass}
                type="number"
                min={0}
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="inbox-pay-purpose" className={labelClass}>
                {s.paymentPurposeLabel}
              </label>
              <input
                id="inbox-pay-purpose"
                className={inputClass}
                value={payPurpose}
                onChange={(e) => setPayPurpose(e.target.value)}
              />
            </div>
          </div>
          {!payOrderId.trim() ? (
            <p className="mt-2 text-xs text-warning-solid">{s.paymentNeedOrder}</p>
          ) : null}
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              disabled={busy || !payOrderId.trim()}
              onClick={() => void createPaymentLink()}
            >
              {busy ? s.paymentCreating : s.paymentCreate}
            </Button>
          </div>
          {copyText ? (
            <div className="mt-3">
              <textarea
                readOnly
                rows={3}
                value={copyText}
                aria-label={s.paymentNotSent}
                className={`${inputClass} h-auto`}
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                className={`${smallButtonClass} mt-2`}
                onClick={() => void copyPaymentText()}
              >
                {copied ? s.paymentCopied : s.paymentCopy}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tool === "template" && conversation.channel === "WHATSAPP" ? (
        <div className="mb-3 rounded-xl border border-border bg-surface-2/40 p-3">
          <p className="mb-2 text-xs text-text-muted">
            {win.state === "open" ? s.templateWindowWarning : s.templateWindowClosedNote}
          </p>
          {templates === null ? (
            <p className="text-xs text-text-muted">{s.loadingMore}</p>
          ) : approved.length === 0 ? (
            <p className="text-xs text-warning-solid">{s.templateNoneApproved}</p>
          ) : (
            <>
              <label htmlFor="inbox-template-pick" className={labelClass}>
                {s.templatePickLabel}
              </label>
              <select
                id="inbox-template-pick"
                className={inputClass}
                value={templateKey}
                onChange={(e) => {
                  setTemplateKey(e.target.value);
                  const t = approved.find(
                    (x) => `${x.name}|${x.language}` === e.target.value,
                  );
                  setTemplateVars(Array.from({ length: t?.variableCount ?? 0 }, () => ""));
                }}
              >
                <option value="">—</option>
                {approved.map((t) => (
                  <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>
                    {t.name} ({t.language}) · {t.status}
                  </option>
                ))}
              </select>
              {selectedTemplate ? (
                <>
                  <p className="mt-2 whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-2 text-xs text-text-main">
                    {selectedTemplate.bodyText}
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {Array.from({ length: selectedTemplate.variableCount }, (_, i) => (
                      <div key={i}>
                        <label htmlFor={`inbox-template-var-${i}`} className={labelClass}>
                          {interpolate(s.templateVariableLabel, { n: i + 1 })}
                        </label>
                        <input
                          id={`inbox-template-var-${i}`}
                          className={inputClass}
                          value={templateVars[i] ?? ""}
                          onChange={(e) =>
                            setTemplateVars((prev) => {
                              const next = [...prev];
                              next[i] = e.target.value;
                              return next;
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void sendTemplate()}
                    >
                      {busy ? s.sending : s.templateSend}
                    </Button>
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
