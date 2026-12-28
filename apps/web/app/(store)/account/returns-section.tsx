"use client";

/**
 * Account returns section (doc 17 batch O7, part 2) — mounted by the
 * /account server page under the order history.
 *
 * Two halves:
 *  1. "আমার রিটার্নসমূহ" — the customer's returns with bilingual
 *     status labels, fetched from GET /api/v1/public/account/returns.
 *     This list is the customer-visible status surface: it is always
 *     current, unlike the SMS updates, which are QUEUED jobs (no
 *     worker/provider until the VPS) — the copy below says exactly
 *     that, never "SMS sent".
 *  2. "রিটার্নের আবেদন" — per DELIVERED order (from the page's own
 *     order list), a form fed by GET .../orders/[id]/returns
 *     (returnable lines with already-claimed quantities subtracted
 *     server-side) and submitted to the same route's POST.
 *
 * Guests cannot apply online (no guest token flow by design) — the
 * section copy sends them to the hotline.
 */
import { useCallback, useEffect, useState } from "react";
import { BdtAmount } from "@/components/ui/numerals";
import { Icon } from "@/components/ui/icon";
import { lineTotalPoisha, qtyNumber } from "@/lib/quantity";
import { formatDisplayDate } from "@/lib/format-date";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";

interface OrderProp {
  id: string;
  orderNo: string;
  status: string;
}

interface ReturnLineView {
  productName: string;
  sku: string;
  quantity: number;
  unitPricePoisha: number;
}

interface ReturnView {
  id: string;
  orderId: string;
  orderNo: string;
  status: string;
  statusLabel: { bn: string; en: string };
  reason: string | null;
  createdAt: string;
  lines: ReturnLineView[];
}

interface ReturnableLine {
  orderItemId: string;
  productName: string;
  sku: string;
  unitPricePoisha: number;
  orderedQuantity: number;
  alreadyRequestedQuantity: number;
  returnableQuantity: number;
}

interface FormFeed {
  eligible: boolean;
  code?: string;
  message?: string;
  windowDays?: number;
  deliveredAt?: string | null;
  lines: ReturnableLine[];
}

type LineChoice = { checked: boolean; quantity: number; reason: string };

function ReturnApplyForm({
  order,
  onDone,
}: {
  order: OrderProp;
  onDone: (message: string) => void;
}) {
  const { locale, t } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [feed, setFeed] = useState<FormFeed | null>(null);
  const [choices, setChoices] = useState<Record<string, LineChoice>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/v1/public/account/orders/${order.id}/returns`);
        const json = (await res.json()) as { data?: FormFeed; error?: { message?: string } };
        if (cancelled) return;
        if (json.data) {
          setFeed(json.data);
          const initial: Record<string, LineChoice> = {};
          for (const line of json.data.lines) {
            initial[line.orderItemId] = { checked: false, quantity: line.returnableQuantity, reason: "" };
          }
          setChoices(initial);
        } else {
          setError(json.error?.message ?? s.returnsLoadFailed);
        }
      } catch {
        if (!cancelled) setError(s.returnsLoadFailedRetry);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [order.id, s]);

  const submit = async () => {
    const items = Object.entries(choices)
      .filter(([, c]) => c.checked)
      .map(([orderItemId, c]) => ({
        orderItemId,
        quantity: c.quantity,
        ...(c.reason.trim() ? { reason: c.reason.trim() } : {}),
      }));
    if (items.length === 0) {
      setError(s.returnsSelectAtLeastOne);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/public/account/orders/${order.id}/returns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, ...(note.trim() ? { customerNote: note.trim() } : {}) }),
      });
      const json = (await res.json()) as {
        data?: { returnId: string; status: string };
        meta?: { sms?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setError(json.error?.message ?? s.returnsSubmitFailed);
        return;
      }
      onDone(
        json.meta?.sms === "queued" ? s.returnsAcceptedSmsQueued : s.returnsAccepted,
      );
    } catch {
      setError(s.returnsSubmitFailedRetry);
    } finally {
      setBusy(false);
    }
  };

  if (error !== null && feed === null) {
    return <p className="mt-2 text-sm leading-6 text-danger">{error}</p>;
  }
  if (feed === null) {
    return <p className="mt-2 text-sm text-text-muted">{s.loading}</p>;
  }
  if (!feed.eligible) {
    return (
      <p className="mt-2 text-sm leading-6 text-text-muted">
        {feed.message ?? s.returnsNotEligible}
      </p>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-border bg-bg-app p-3.5">
      <p className="text-xs leading-5 text-text-muted">
        {interpolate(s.returnsDeliveredOn, {
          date: feed.deliveredAt ? formatDisplayDate(feed.deliveredAt, locale) : "—",
        })}{" "}
        · {interpolate(s.returnsWindow, { days: feed.windowDays ?? 7 })}
      </p>
      <ul className="mt-2.5 space-y-2.5">
        {feed.lines.map((line) => {
          const choice = choices[line.orderItemId] ?? { checked: false, quantity: 0, reason: "" };
          const disabled = line.returnableQuantity <= 0;
          return (
            <li key={line.orderItemId} className="rounded-lg border border-border bg-card px-3 py-2.5">
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={disabled}
                  checked={choice.checked}
                  onChange={(e) =>
                    setChoices((prev) => ({
                      ...prev,
                      [line.orderItemId]: { ...choice, checked: e.target.checked },
                    }))
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text-main">
                    {line.productName}
                  </span>
                  <span className="mt-0.5 block text-xs text-text-muted">
                    {line.sku} · <BdtAmount poisha={line.unitPricePoisha} /> ·{" "}
                    {interpolate(s.returnsBought, { count: line.orderedQuantity })}
                    {line.alreadyRequestedQuantity > 0
                      ? ` · ${interpolate(s.returnsPreviouslyRequested, { count: line.alreadyRequestedQuantity })}`
                      : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="text-xs text-text-muted">{t.quantity}</span>
                  <input
                    type="number"
                    min={0.001}
                    step={0.001}
                    max={line.returnableQuantity}
                    disabled={disabled || !choice.checked}
                    value={choice.quantity}
                    onChange={(e) =>
                      setChoices((prev) => ({
                        ...prev,
                        [line.orderItemId]: {
                          ...choice,
                          // Wave 59: fractional returns allowed to
                          // 3 decimals (weighted lines); milli-exact.
                          quantity: Math.min(
                            line.returnableQuantity,
                            Math.max(0.001, qtyNumber(Number(e.target.value) || 0)),
                          ),
                        },
                      }))
                    }
                    className="w-16 rounded-md border border-border bg-card px-2 py-1 text-sm text-text-main"
                  />
                </span>
              </label>
              {choice.checked ? (
                <input
                  type="text"
                  maxLength={300}
                  placeholder={s.returnsReasonPlaceholder}
                  value={choice.reason}
                  onChange={(e) =>
                    setChoices((prev) => ({
                      ...prev,
                      [line.orderItemId]: { ...choice, reason: e.target.value },
                    }))
                  }
                  className="mt-2 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-text-main"
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      <textarea
        maxLength={500}
        rows={2}
        placeholder={s.returnsNotePlaceholder}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="mt-2.5 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-text-main"
      />
      {error !== null ? <p className="mt-2 text-sm leading-6 text-danger">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={submit}
          className="rounded-lg bg-primary-strong px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {busy ? s.returnsSubmitting : s.returnsSubmit}
        </button>
      </div>
    </div>
  );
}

export default function ReturnsSection({ orders }: { orders: OrderProp[] }) {
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [returns, setReturns] = useState<ReturnView[] | null>(null);
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/public/account/returns");
      const json = (await res.json()) as { data?: { returns: ReturnView[] } };
      setReturns(json.data?.returns ?? []);
    } catch {
      setReturns([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const deliveredOrders = orders.filter((o) => o.status === "DELIVERED");

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.myReturns}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-strong text-white"
        >
          <Icon name="rotate-ccw" size={18} />
        </span>
        {s.myReturns}
      </h2>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.returnsIntro}
      </p>
      <p className="mt-1 text-sm leading-6 text-text-muted">
        {s.returnsGuestNote}
      </p>

      {flash !== null ? (
        <p className="mt-3 rounded-lg bg-secondary px-3.5 py-2.5 text-sm leading-6 text-primary-strong">
          {flash}
        </p>
      ) : null}

      {returns === null ? (
        <p className="mt-4 text-sm text-text-muted">{s.loading}</p>
      ) : returns.length === 0 ? (
        <p className="mt-4 text-sm leading-6 text-text-muted">{s.returnsNone}</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {returns.map((r) => (
            <li key={r.id} className="rounded-xl border border-border px-4 py-3">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary-strong"
                >
                  <Icon name="rotate-ccw" size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-text-main">
                      <a
                        href={`/track?orderNo=${encodeURIComponent(r.orderNo)}`}
                        className="hover:text-primary-strong hover:underline"
                      >
                        {r.orderNo}
                      </a>
                      <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong">
                        {r.statusLabel[locale]}
                      </span>
                    </p>
                    <span className="shrink-0 text-xs text-text-muted">{formatDisplayDate(r.createdAt, locale)}</span>
                  </div>
                  {r.lines.length > 0 ? (
                    <ul className="mt-1.5 space-y-0.5 text-xs leading-5 text-text-muted">
                      {r.lines.map((line, i) => (
                        <li key={i}>
                          {line.productName} × {line.quantity} —{" "}
                          <BdtAmount poisha={lineTotalPoisha(line.unitPricePoisha, line.quantity)} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {r.reason ? <p className="mt-1 text-xs leading-5 text-text-muted">{s.reasonLabel}: {r.reason}</p> : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {deliveredOrders.length > 0 ? (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="text-sm font-bold text-text-main">{s.returnsNewHeading}</h3>
          <ul className="mt-2 space-y-2">
            {deliveredOrders.map((order) => (
              <li key={order.id} className="rounded-xl border border-border px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="flex items-center gap-2.5 text-sm font-medium text-text-main">
                    <span
                      aria-hidden="true"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary text-primary-strong"
                    >
                      <Icon name="package" size={15} />
                    </span>
                    {order.orderNo}
                  </p>
                  <button
                    type="button"
                    onClick={() => setOpenOrderId(openOrderId === order.id ? null : order.id)}
                    className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-primary-strong hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {s.returnsApplyButton}
                  </button>
                </div>
                {openOrderId === order.id ? (
                  <ReturnApplyForm
                    order={order}
                    onDone={(message) => {
                      setFlash(message);
                      setOpenOrderId(null);
                      void load();
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
