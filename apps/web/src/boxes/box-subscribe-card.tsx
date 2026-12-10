"use client";

/**
 * "Subscription box" card for the PDP (ADV-23 vertical 4) — the box
 * sibling of the Subscribe & Save card, rendered only for a listed
 * box variant while module.subscriptions AND
 * module.subscription_boxes are ON.
 *
 * It creates through the SAME wave-51 endpoint
 * (POST /api/v1/public/account/subscriptions) — a box subscription
 * is a Subscription row; the box layer lives in the config list,
 * the cycle contents and the generator branch, not in a second
 * signup flow. The only choices offered are the cycle kinds the
 * merchant enabled in boxes.config (weekly / monthly).
 *
 * Honesty rules, mirroring the engine's:
 *  - The discount badge renders ONLY for a real configured
 *    discount (the effective bps the generator will apply).
 *  - The next cycle's contents are shown ONLY when the merchant
 *    has announced them; otherwise the card says the list is not
 *    out yet AND that no order is generated for a cycle without a
 *    list — an unannounced box is never silently filled with the
 *    previous cycle.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { formatBdt } from "@/checkout/pricing";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { SUBSCRIBE_STRINGS } from "@/subscriptions/strings";
import {
  INTERVAL_LABELS,
  formatBpsPercent,
  formatSubscriptionDate,
} from "@/subscriptions/labels";
import type { SubscribeVariantOption } from "@/subscriptions/subscribe-save-card";
import { CYCLE_INTERVALS } from "./cycles";
import type { BoxPdpData } from "./service";

interface AddressOption {
  id: string;
  label: string | null;
  division: string;
  district: string;
  upazila: string;
  addressLine: string;
  isDefault: boolean;
}

interface OptionsResponse {
  data?: { addresses: AddressOption[] };
  error?: { message?: string };
}

type LoadState =
  | { kind: "loading" }
  | { kind: "guest" }
  | { kind: "ready"; addresses: AddressOption[] }
  | { kind: "error" };

function fmtQty(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

export function BoxSubscribeCard({
  variants,
  data,
}: {
  variants: SubscribeVariantOption[];
  data: BoxPdpData;
}) {
  const { locale, t } = useLocale();
  const s = pick(locale, SUBSCRIBE_STRINGS);
  const offeredIntervals = data.cycles.map((kind) => CYCLE_INTERVALS[kind]);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [variantId, setVariantId] = useState<string>(variants[0]?.id ?? "");
  const [interval, setInterval] = useState<"WEEKLY" | "MONTHLY">(
    offeredIntervals[0] ?? "MONTHLY",
  );
  const [quantity, setQuantity] = useState(1);
  const [addressId, setAddressId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneNextRunAt, setDoneNextRunAt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/v1/public/account/subscriptions");
        if (cancelled) return;
        if (res.status === 401) {
          setLoad({ kind: "guest" });
          return;
        }
        if (!res.ok) {
          setLoad({ kind: "error" });
          return;
        }
        const json = (await res.json()) as OptionsResponse;
        const addresses = json.data?.addresses ?? [];
        setLoad({ kind: "ready", addresses });
        const preferred = addresses.find((a) => a.isDefault) ?? addresses[0];
        if (preferred) setAddressId(preferred.id);
      } catch {
        if (!cancelled) setLoad({ kind: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = variants.find((v) => v.id === variantId) ?? variants[0];
  const preview =
    selected !== undefined ? data.previews[selected.id]?.[interval] : undefined;
  // Cycle note is stored bilingually (noteBn / noteEn in boxes/contents.ts);
  // pick the active locale's note, falling back to Bangla when the merchant
  // only wrote one.
  const cycleNote =
    preview?.cycle == null
      ? undefined
      : locale === "bn"
        ? preview.cycle.noteBn
        : (preview.cycle.noteEn ?? preview.cycle.noteBn);

  async function subscribe() {
    if (selected === undefined || addressId === "") return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/account/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          variantId: selected.id,
          quantity,
          interval,
          addressId,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { subscription?: { nextRunAt?: string } };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(json?.error?.message ?? s.subFailed);
        return;
      }
      setDoneNextRunAt(json?.data?.subscription?.nextRunAt ?? null);
    } catch {
      setError(s.subFailedConn);
    } finally {
      setBusy(false);
    }
  }

  const selectClass =
    "w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-brand-500/40";

  return (
    <section className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 p-4 dark:border-brand-400/25 dark:bg-brand-500/10">
      <h3 className="text-sm font-bold text-brand-900 dark:text-brand-100">
        {s.boxTitle}
        {data.discountBps > 0 ? (
          <span className="ml-2 rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold text-white">
            {interpolate(s.boxDiscountBadge, { percent: formatBpsPercent(data.discountBps) })}
          </span>
        ) : null}
      </h3>
      <p className="mt-1 text-sm leading-relaxed text-brand-800 dark:text-brand-200">
        {s.boxBody}
      </p>

      {preview !== undefined ? (
        <div className="mt-3 rounded-xl bg-surface p-3 text-sm text-text-main">
          <p className="font-semibold">
            {interpolate(s.boxNextBox, { cycleKey: preview.cycleKey })}
            {cycleNote ? ` — ${cycleNote}` : ""}
          </p>
          {preview.cycle !== null && preview.cycle !== undefined ? (
            <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-text-muted">
              {preview.cycle.items.map((item) => (
                <li key={item.variantId}>
                  {item.productName} — {item.variantLabel} × {fmtQty(item.quantity)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-text-muted">
              {s.boxCycleUnannounced}
            </p>
          )}
        </div>
      ) : null}

      {load.kind === "loading" ? (
        <p className="mt-3 text-sm text-brand-800/70 dark:text-brand-200/70">{t.loading}</p>
      ) : load.kind === "guest" ? (
        <p className="mt-3 text-sm text-brand-900 dark:text-brand-100">
          {s.boxGuestBefore}{" "}
          <Link href="/account" className="font-semibold underline">
            {s.subLoginCta}
          </Link>{" "}
          {s.boxGuestAfter}
        </p>
      ) : load.kind === "error" ? (
        <p className="mt-3 text-sm text-brand-900 dark:text-brand-100">
          {s.subLoadError}
        </p>
      ) : doneNextRunAt !== null ? (
        <div className="mt-3 rounded-xl bg-surface p-3 text-sm text-text-main">
          <p className="font-semibold">{s.boxDoneTitle}</p>
          <p className="mt-1 text-text-muted">
            {interpolate(s.boxDoneBefore, {
              date: formatSubscriptionDate(doneNextRunAt, locale),
            })}{" "}
            <Link href="/account/subscriptions" className="font-semibold text-brand-700 hover:underline">
              {s.subMySubscriptions}
            </Link>{" "}
            {s.subDoneAfter}
          </p>
        </div>
      ) : load.addresses.length === 0 ? (
        <p className="mt-3 text-sm text-brand-900 dark:text-brand-100">
          {s.subAddressBefore}{" "}
          <Link href="/account" className="font-semibold underline">
            {s.subAddAddressCta}
          </Link>
          {s.subAddressAfter}
        </p>
      ) : (
        <div className="mt-3 grid gap-2.5">
          {variants.length > 1 ? (
            <select
              className={selectClass}
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
              aria-label={s.boxVariantAria}
            >
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label} — {formatBdt(v.pricePoisha)}
                </option>
              ))}
            </select>
          ) : selected ? (
            <p className="text-sm font-medium text-brand-900 dark:text-brand-100">
              {selected.label} — {formatBdt(selected.pricePoisha)}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2.5">
            <select
              className={selectClass}
              value={interval}
              onChange={(e) => setInterval(e.target.value as "WEEKLY" | "MONTHLY")}
              aria-label={s.boxCycleAria}
            >
              {offeredIntervals.map((key) => (
                <option key={key} value={key}>
                  {INTERVAL_LABELS[key]?.[locale] ?? key}
                </option>
              ))}
            </select>
            <select
              className={selectClass}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              aria-label={s.boxQtyAria}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {interpolate(s.boxQtyEach, { n })}
                </option>
              ))}
            </select>
          </div>
          <select
            className={selectClass}
            value={addressId}
            onChange={(e) => setAddressId(e.target.value)}
            aria-label={s.subAddressAria}
          >
            {load.addresses.map((a) => (
              <option key={a.id} value={a.id}>
                {(a.label ? `${a.label}: ` : "") + `${a.addressLine}, ${a.upazila}, ${a.district}`}
              </option>
            ))}
          </select>
          {error ? (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
              {error}
            </p>
          ) : null}
          <button
            type="button"
            disabled={busy || selected === undefined || selected.stock <= 0}
            onClick={subscribe}
            className="inline-flex items-center justify-center rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? s.subBusy : s.boxSubscribeCta}
          </button>
          {selected !== undefined && selected.stock <= 0 ? (
            <p className="text-xs text-brand-800/80 dark:text-brand-200/80">
              {s.boxOutOfStock}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
