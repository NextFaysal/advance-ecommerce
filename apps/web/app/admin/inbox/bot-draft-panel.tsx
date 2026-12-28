"use client";

/**
 * Bot draft panel — F-commerce order bot v1 (doc 22 ADV-6 part 3).
 *
 * STANDALONE: the parent mounts this inside the inbox screen with
 * only a conversationId. It talks to the bot API routes:
 *   GET  /api/v1/admin/inbox/conversations/[id]/bot-draft
 *   POST .../bot-draft            (regenerate)
 *   POST .../bot-draft/confirm    (staff one-tap -> REAL order)
 *   POST .../bot-draft/dismiss
 *
 * The draft it shows is the server's parser output (engine
 * "parser-rules-v1" — rules + the Bangla address parser, NO LLM),
 * computed on read. The phone is displayed MASKED only; the full
 * number never renders here. Confirm stays disabled with the reason
 * shown whenever the draft is incomplete or the parser confidence is
 * low — staff then fix it in the existing conversion panel instead.
 */
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { INBOX_STRINGS, type InboxStrings } from "./strings";
import { apiErrorText } from "@/admin/api-error";

interface BotDraftView {
  engine: string;
  customerName: string;
  phoneMasked: string | null;
  address: {
    division?: string;
    district?: string;
    upazila?: string;
    addressLine?: string;
  };
  addressConfidence: number;
  items: {
    variantId: string;
    quantity: number;
    source?: "card" | "name_match";
    confidence?: number;
    productTitle?: string;
  }[];
  itemsNeedStaffReview?: boolean;
  missingFields: string[];
  errors: string[];
  ready: boolean;
  confirmable: boolean;
}

type PanelState =
  | { kind: "loading" }
  | { kind: "disabled"; message: string }
  | { kind: "error"; message: string }
  | { kind: "dismissed" }
  | { kind: "draft"; draft: BotDraftView }
  | {
      kind: "ordered";
      orderNo: string;
      totalPoisha: number | null;
    };

function missingLabels(s: InboxStrings): Record<string, string> {
  return {
    phone: s.botMissingPhone,
    items: s.botMissingItems,
    customerName: s.botMissingName,
    "address.division": s.botMissingDivision,
    "address.district": s.botMissingDistrict,
    "address.upazila": s.botMissingUpazila,
    "address.addressLine": s.botMissingAddressLine,
  };
}

function confidenceBadge(confidence: number, s: InboxStrings) {
  const pct = Math.round(confidence * 100);
  const tone = confidence >= 0.8 ? "success" : confidence >= 0.5 ? "warning" : "danger";
  return <Badge tone={tone}>{interpolate(s.botConfidence, { pct })}</Badge>;
}

export default function BotDraftPanel({
  conversationId,
}: {
  conversationId: string;
}) {
  const { locale } = useLocale();
  const s = pick(locale, INBOX_STRINGS);
  const [state, setState] = useState<PanelState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const base = `/api/v1/admin/inbox/conversations/${conversationId}/bot-draft`;

  const load = useCallback(
    async (regenerate: boolean) => {
      setBusy(true);
      setActionError(null);
      try {
        const res = await fetch(base, { method: regenerate ? "POST" : "GET" });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const code = body?.error?.code as string | undefined;
          if (code === "FEATURE_LOCKED" || code === "BOT_DISABLED") {
            setState({
              kind: "disabled",
              message:
                apiErrorText(body?.error, locale, s.botDisabledFallback),
            });
          } else {
            setState({
              kind: "error",
              message: apiErrorText(body?.error, locale, `HTTP ${res.status}`),
            });
          }
          return;
        }
        if (body?.data?.dismissed || !body?.data?.draft) {
          setState({ kind: "dismissed" });
          return;
        }
        setState({ kind: "draft", draft: body.data.draft as BotDraftView });
      } catch {
        setState({ kind: "error", message: s.botNetworkError });
      } finally {
        setBusy(false);
      }
    },
    [base, s, locale],
  );

  useEffect(() => {
    setState({ kind: "loading" });
    void load(false);
  }, [load, conversationId]);

  async function act(path: string, onOk: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`${base}/${path}`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(apiErrorText(body?.error, locale, `HTTP ${res.status}`));
        return;
      }
      onOk();
      if (path === "confirm") {
        setState({
          kind: "ordered",
          orderNo: body?.data?.order?.orderNo ?? "",
          totalPoisha: body?.data?.order?.totalPoisha ?? null,
        });
      }
    } catch {
      setActionError(s.botNetworkError);
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === "loading") {
    return (
      <div
        role="status"
        aria-label={s.botLoading}
        className="rounded-2xl border border-border/60 bg-surface-2/40 px-4 py-3 shadow-xs"
      >
        <div aria-hidden="true" className="space-y-2">
          <div className="h-4 w-32 animate-pulse rounded bg-surface-2" />
          <div className="h-4 w-full animate-pulse rounded bg-surface-2" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-surface-2" />
        </div>
      </div>
    );
  }

  if (state.kind === "disabled") {
    return (
      <div className="rounded-2xl border border-dashed border-border-strong bg-surface-2/40 px-4 py-3 text-sm text-text-muted">
        {s.botDisabledPrefix}{state.message}
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="rounded-2xl border border-dashed border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">
        {s.botLoadFailedPrefix}{state.message}
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(false)}
          className="ml-2 underline"
        >
          {s.retry}
        </button>
      </div>
    );
  }

  if (state.kind === "ordered") {
    return (
      <div className="rounded-2xl border border-success-solid/30 bg-success-soft px-4 py-3 text-sm text-text-main shadow-xs">
        {s.botOrderedPrefix}<strong>{state.orderNo}</strong>
        {state.totalPoisha !== null
          ? interpolate(s.botTotalSuffix, { amount: (state.totalPoisha / 100).toLocaleString(locale === "bn" ? "bn-BD" : "en-US") })
          : ""}
      </div>
    );
  }

  if (state.kind === "dismissed") {
    return (
      <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 text-sm shadow-xs">
        <span className="text-text-muted">
          {s.botDismissedText}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(true)}
          className="ml-2 inline-flex min-h-[44px] items-center rounded-lg border border-border bg-card px-3 py-1 text-xs text-text-main hover:bg-surface-2"
        >
          {s.botRegenerate}
        </button>
        {actionError ? (
          <p className="mt-1 text-xs text-danger">{actionError}</p>
        ) : null}
      </div>
    );
  }

  const { draft } = state;
  const confirmBlockedReason = draft.itemsNeedStaffReview
    ? s.botItemsNeedReview
    : !draft.ready
      ? s.botBlockedIncomplete
      : !draft.confirmable
        ? s.botBlockedLowConfidence
        : null;

  return (
    <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 text-sm shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{s.botTitle}</span>
        {confidenceBadge(draft.addressConfidence, s)}
        <span className="text-xs text-text-muted">
          {s.botEngineNote}
        </span>
      </div>

      <dl className="mt-2 space-y-1">
        <div>
          <dt className="inline font-medium">{s.botNameLabel}</dt>
          <dd className="inline">{draft.customerName || "—"}</dd>
        </div>
        <div>
          <dt className="inline font-medium">{s.botPhoneLabel}</dt>
          <dd className="inline">{draft.phoneMasked ?? s.notFound}</dd>
        </div>
        <div>
          <dt className="inline font-medium">{s.botAddressLabel}</dt>
          <dd className="inline">
            {[
              draft.address.addressLine,
              draft.address.upazila,
              draft.address.district,
              draft.address.division,
            ]
              .filter(Boolean)
              .join(", ") || s.notFound}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">{s.botItemsLabel}</dt>
          <dd className="inline">
            {draft.items.length > 0
              ? draft.items
                  .map(
                    (i) =>
                      `${i.productTitle ?? `${i.variantId.slice(0, 8)}…`} × ${i.quantity}` +
                      (i.source === "name_match"
                        ? ` (${interpolate(s.botItemNameMatch, {
                            pct: Math.round((i.confidence ?? 0) * 100),
                          })})`
                        : i.source === "card"
                          ? ` (${s.botItemCard})`
                          : ""),
                  )
                  .join(", ")
              : s.notFound}
          </dd>
        </div>
      </dl>

      {draft.itemsNeedStaffReview ? (
        <p role="alert" className="mt-2 rounded-xl bg-warning-soft px-3 py-2 text-xs font-medium text-text-main">
          {s.botItemsNeedReview}
        </p>
      ) : null}

      {draft.missingFields.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="text-xs font-medium text-warning-solid">{s.botMissingLabel}</span>
          {draft.missingFields.map((f) => (
            <Badge key={f} tone="warning">
              {missingLabels(s)[f] ?? f}
            </Badge>
          ))}
        </div>
      ) : null}

      {draft.errors.length > 0 ? (
        <ul className="mt-1 list-inside list-disc text-xs text-danger">
          {draft.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || confirmBlockedReason !== null}
          title={confirmBlockedReason ?? undefined}
          onClick={() => void act("confirm", () => undefined)}
          className="inline-flex min-h-[44px] items-center rounded-lg bg-primary-strong px-3 py-1.5 text-sm font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {s.botConfirm}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void act("dismiss", () => setState({ kind: "dismissed" }))
          }
          className="inline-flex min-h-[44px] items-center rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-text-main hover:bg-surface-2"
        >
          {s.botDismiss}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(true)}
          className="inline-flex min-h-[44px] items-center rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-text-main hover:bg-surface-2"
        >
          {s.botRegenerate}
        </button>
      </div>
      {confirmBlockedReason ? (
        <p className="mt-1 text-xs text-warning-solid">{confirmBlockedReason}</p>
      ) : null}
      {actionError ? (
        <p className="mt-1 text-xs text-danger">{actionError}</p>
      ) : null}
    </div>
  );
}
