"use client";

/**
 * Subscriptions manager — /account/subscriptions (ADV-18 remainder).
 *
 * Self-fetching client component: loads the customer's subscriptions
 * + saved addresses from GET /api/v1/public/account/subscriptions and
 * performs every change through the public API (the server
 * re-verifies ownership on each call — this component never sends a
 * customer id). Create sources: variants from the customer's past
 * orders (server-passed props) + one of their saved addresses.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatBdt } from "@/checkout/pricing";
import {
  INTERVAL_LABELS,
  STATUS_LABELS,
  SUBSCRIPTION_INTERVALS,
  formatBpsPercent,
  formatSubscriptionDate,
  type SubscriptionInterval,
} from "@/subscriptions/labels";
import type { SubscriptionView } from "@/subscriptions/service";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "../strings";
import type { BoxSubscriptionExtra } from "@/boxes/service";

export interface PurchasableOption {
  variantId: string;
  label: string;
}

interface AddressOption {
  id: string;
  label: string | null;
  division: string;
  district: string;
  upazila: string;
  addressLine: string;
  isDefault: boolean;
}

interface ListResponse {
  data?: {
    subscriptions: SubscriptionView[];
    addresses: AddressOption[];
    discountBps: number;
    /** ADV-23 vertical 4: box extras by subscription id (absent /
     *  empty while the boxes layer is OFF). */
    boxes?: Record<string, BoxSubscriptionExtra>;
  };
  error?: { message?: string };
}

function fmtQty(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

const selectClass =
  "rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-ring/40";
const smallButton =
  "inline-flex items-center rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-text-main transition hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50";

export function SubscriptionsManager({ purchasable }: { purchasable: PurchasableOption[] }) {
  const { locale } = useLocale();
  const str = pick(locale, ACCOUNT_STRINGS);
  const [subscriptions, setSubscriptions] = useState<SubscriptionView[] | null>(null);
  const [boxes, setBoxes] = useState<Record<string, BoxSubscriptionExtra>>({});
  const [addresses, setAddresses] = useState<AddressOption[]>([]);
  const [discountBps, setDiscountBps] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create-form state
  const [variantId, setVariantId] = useState(purchasable[0]?.variantId ?? "");
  const [interval, setInterval] = useState<SubscriptionInterval>("MONTHLY");
  const [quantity, setQuantity] = useState(1);
  const [addressId, setAddressId] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/public/account/subscriptions");
      const json = (await res.json().catch(() => null)) as ListResponse | null;
      if (!res.ok || json?.data === undefined) {
        setLoadError(json?.error?.message ?? str.subsLoadFailed);
        return;
      }
      setSubscriptions(json.data.subscriptions);
      setBoxes(json.data.boxes ?? {});
      setAddresses(json.data.addresses);
      setDiscountBps(json.data.discountBps);
      setAddressId((prev) => {
        if (prev !== "") return prev;
        const preferred = json.data?.addresses.find((a) => a.isDefault) ?? json.data?.addresses[0];
        return preferred?.id ?? "";
      });
    } catch {
      setLoadError(str.subsLoadFailedConn);
    }
  }, [str]);

  useEffect(() => {
    void load();
  }, [load]);

  async function patch(id: string, body: Record<string, unknown>, okMessage: string) {
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/public/account/subscriptions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setNotice(json?.error?.message ?? str.subsChangeFailed);
        return;
      }
      setNotice(okMessage);
      await load();
    } catch {
      setNotice(str.subsChangeFailedConn);
    } finally {
      setBusyId(null);
    }
  }

  async function create() {
    if (variantId === "" || addressId === "") return;
    setCreating(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/public/account/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variantId, quantity, interval, addressId }),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setNotice(json?.error?.message ?? str.subsCreateFailed);
        return;
      }
      setNotice(str.subsCreated);
      await load();
    } catch {
      setNotice(str.subsCreateFailedConn);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="mt-6 space-y-6">
      {notice ? (
        <p role="status" className="rounded-xl border border-border bg-surface-2/60 px-4 py-3 text-sm text-text-main">
          {notice}
        </p>
      ) : null}

      {/* Create */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-card">
        <h2 className="font-display text-base font-bold text-text-main">{str.subsNewHeading}</h2>
        {discountBps > 0 ? (
          <p className="mt-1 text-sm text-text-muted">
            {interpolate(str.subsDiscountNote, { pct: formatBpsPercent(discountBps) })}
          </p>
        ) : null}
        {purchasable.length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-text-muted">
            {str.subsNoOrdersBefore}{" "}
            <Link href="/shop" className="font-semibold text-primary-strong hover:underline">
              {str.subsGoShop}
            </Link>
            {locale === "bn" ? "।" : "."}
          </p>
        ) : addresses.length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-text-muted">
            {str.subsNoAddressBefore}{" "}
            <Link href="/account" className="font-semibold text-primary-strong hover:underline">
              {str.subsAddAddress}
            </Link>
            {locale === "bn" ? "।" : "."}
          </p>
        ) : (
          <div className="mt-3 grid gap-2.5">
            <select className={selectClass} value={variantId} onChange={(e) => setVariantId(e.target.value)} aria-label={str.subsProductAria}>
              {purchasable.map((p) => (
                <option key={p.variantId} value={p.variantId}>
                  {p.label}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2.5">
              <select
                className={selectClass}
                value={interval}
                onChange={(e) => setInterval(e.target.value as SubscriptionInterval)}
                aria-label={str.subsIntervalAria}
              >
                {SUBSCRIPTION_INTERVALS.map((key) => (
                  <option key={key} value={key}>
                    {INTERVAL_LABELS[key][locale]}
                  </option>
                ))}
              </select>
              <select
                className={selectClass}
                value={quantity}
                onChange={(e) => setQuantity(Number(e.target.value))}
                aria-label={str.subsQuantityAria}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {interpolate(str.subsQtyEach, { n })}
                  </option>
                ))}
              </select>
            </div>
            <select className={selectClass} value={addressId} onChange={(e) => setAddressId(e.target.value)} aria-label={str.subsAddressAria}>
              {addresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {(a.label ? `${a.label}: ` : "") + `${a.addressLine}, ${a.upazila}, ${a.district}`}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={creating}
              onClick={create}
              className="brand-gradient inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-md transition disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creating ? str.subsCreating : str.subsStart}
            </button>
          </div>
        )}
      </section>

      {/* List */}
      <section>
        <h2 className="font-display text-base font-bold text-text-main">{str.subsMyListHeading}</h2>
        {loadError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-danger">
            {loadError}
          </p>
        ) : subscriptions === null ? (
          <p className="mt-3 text-sm text-text-muted">{str.loading}</p>
        ) : subscriptions.length === 0 ? (
          <p className="mt-3 text-sm text-text-muted">{str.subsNone}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {subscriptions.map((s) => (
              <li key={s.id} className="rounded-2xl border border-border bg-card p-4 shadow-card sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold leading-snug text-text-main">
                      {s.productName} — {s.variantLabel}
                      {boxes[s.id] ? (
                        <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong dark:bg-secondary0/15 dark:text-primary-strong">
                          {str.subsBoxBadge}
                        </span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-sm text-text-muted">
                      {formatBdt(s.unitPricePoisha)} × {s.quantity} · {INTERVAL_LABELS[s.interval as SubscriptionInterval]?.[locale] ?? s.interval} ·
                      {str.subsCod}
                    </p>
                  </div>
                  <span
                    className={
                      s.status === "ACTIVE"
                        ? "rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success-solid"
                        : s.status === "PAUSED"
                          ? "rounded-full bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning-solid"
                          : "rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold text-text-muted"
                    }
                  >
                    {STATUS_LABELS[s.status]?.[locale] ?? s.status}
                  </span>
                </div>
                <p className="mt-2 text-sm text-text-muted">
                  {str.subsAddressPrefix} {s.address.addressLine}, {s.address.upazila}, {s.address.district}
                </p>
                {boxes[s.id] ? (
                  <div className="mt-2 rounded-xl bg-surface-2/60 p-3 text-sm">
                    <p className="font-semibold text-text-main">
                      {interpolate(str.subsNextBox, { cycle: boxes[s.id]?.nextCycleKey ?? "" })}
                      {boxes[s.id]?.nextContents?.noteBn
                        ? ` — ${boxes[s.id]?.nextContents?.noteBn}`
                        : ""}
                    </p>
                    {boxes[s.id]?.nextContents ? (
                      <ul className="mt-1 list-inside list-disc space-y-0.5 text-text-muted">
                        {boxes[s.id]?.nextContents?.items.map((item) => (
                          <li key={item.variantId}>
                            {item.productName} — {item.variantLabel} × {fmtQty(item.quantity)}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 text-text-muted">
                        {str.subsBoxNotAnnounced}
                      </p>
                    )}
                    {boxes[s.id]?.lastContents ? (
                      <>
                        <p className="mt-2 font-semibold text-text-main">
                          {interpolate(str.subsLastBox, { cycle: boxes[s.id]?.lastCycleKey ?? "" })}
                        </p>
                        <ul className="mt-1 list-inside list-disc space-y-0.5 text-text-muted">
                          {boxes[s.id]?.lastContents?.items.map((item) => (
                            <li key={item.variantId}>
                              {item.productName} — {item.variantLabel} × {fmtQty(item.quantity)}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </div>
                ) : null}
                {s.status === "ACTIVE" ? (
                  <p className="mt-1 text-sm text-text-muted">
                    {interpolate(str.subsNextOrder, { date: formatSubscriptionDate(s.nextRunAt, locale) })}
                    {s.lastRunAt ? ` · ${interpolate(str.subsLastOrder, { date: formatSubscriptionDate(s.lastRunAt, locale) })}` : ""}
                  </p>
                ) : null}
                {s.lastError ? (
                  <p className="mt-1 text-sm font-medium text-danger">
                    {interpolate(str.subsLastCycleProblem, { error: s.lastError })}
                  </p>
                ) : null}
                {s.status !== "CANCELLED" ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <select
                      className={selectClass + " py-1.5 text-xs"}
                      value={s.interval}
                      disabled={busyId === s.id}
                      onChange={(e) =>
                        patch(s.id, { interval: e.target.value }, str.subsIntervalChanged)
                      }
                      aria-label={str.subsChangeIntervalAria}
                    >
                      {SUBSCRIPTION_INTERVALS.map((key) => (
                        <option key={key} value={key}>
                          {INTERVAL_LABELS[key][locale]}
                        </option>
                      ))}
                    </select>
                    <select
                      className={selectClass + " py-1.5 text-xs"}
                      value={s.quantity}
                      disabled={busyId === s.id}
                      onChange={(e) =>
                        patch(s.id, { quantity: Number(e.target.value) }, str.subsQuantityChanged)
                      }
                      aria-label={str.subsChangeQuantityAria}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                        <option key={n} value={n}>
                          {interpolate(str.subsQtyOnly, { n })}
                        </option>
                      ))}
                    </select>
                    {s.status === "ACTIVE" ? (
                      <button type="button" className={smallButton} disabled={busyId === s.id} onClick={() => patch(s.id, { action: "pause" }, str.subsPausedMsg)}>
                        {str.subsPause}
                      </button>
                    ) : (
                      <button type="button" className={smallButton} disabled={busyId === s.id} onClick={() => patch(s.id, { action: "resume" }, str.subsResumedMsg)}>
                        {str.subsResume}
                      </button>
                    )}
                    <button
                      type="button"
                      className={smallButton + " border-danger/40 text-danger hover:bg-danger-soft"}
                      disabled={busyId === s.id}
                      onClick={() => patch(s.id, { action: "cancel" }, str.subsCancelledMsg)}
                    >
                      {str.subsCancel}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
