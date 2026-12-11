"use client";

/**
 * B2B wholesale quantity tiers card — /admin/b2b (W7, 2026-12-11).
 *
 * Self-fetching editor for the `b2b.tiers` Setting doc via
 *   GET /api/v1/admin/b2b/tiers -> { tiers, variants }
 *   PUT /api/v1/admin/b2b/tiers -> { tiers, reason }
 * One save replaces the whole doc; the API validates shape AND live
 * references and rejects the whole write with every problem listed.
 * A reason is required and the change is audited (settings.update).
 * Adding a variant reuses the staff-quotation variant search
 * (GET /api/v1/admin/b2b/quotations/variant-search, b2b.view).
 *
 * Pricing rule the card explains: a group OVERRIDE is the contract
 * price and wins at any quantity; otherwise the buyer pays the
 * LOWEST of { quantity tier, group discount, catalogue } for the
 * line quantity — ordering more never raises the unit price. Tier
 * prices snapshot into a quotation when the buyer submits an
 * RFQ/bulk order; editing tiers never re-prices a quotation, and
 * tiers never apply to retail checkout/POS.
 *
 * Strings are LOCAL to this file (bn+en) so the coordinator can
 * mount the card without touching the shared admin strings.
 * MOUNT: import { B2bTiersCard } from "./tiers-card"; and render
 * <B2bTiersCard canManage={canManage} /> beside <B2bGroupsCard /> on
 * app/admin/b2b/page.tsx (same module.b2b gate as the rest of the
 * page; canManage=false renders view-only, and the API enforces
 * b2b.view for reads and b2b.manage for saves regardless).
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatPoisha } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { poishaToTakaInput, takaToPoisha } from "@/b2b/customer-admin";

const bn = {
  title: "পাইকারি পরিমাণ-ভিত্তিক মূল্য (Quantity Tiers)",
  desc: "বেশি পরিমাণে কিনলে ইউনিট মূল্য কমবে। গ্রুপ ওভাররাইড থাকলে সেটাই চুক্তির মূল্য — সব পরিমাণে প্রযোজ্য। ওভাররাইড না থাকলে ক্রেতা পাবেন সবচেয়ে কমটি: পরিমাণ-স্তর, গ্রুপ ছাড়, অথবা ক্যাটালগ মূল্য। RFQ/বাল্ক অর্ডার জমার সময় লাইনের মোট পরিমাণ অনুযায়ী মূল্য কোটেশনে স্ন্যাপশট হয়; খুচরা চেকআউট/POS-এ এই স্তর প্রযোজ্য নয়।",
  loading: "লোড হচ্ছে…",
  loadFailed: "পরিমাণ-স্তর লোড করা যায়নি।",
  serverUnreachable: "সার্ভারে পৌঁছানো যায়নি। আবার চেষ্টা করুন।",
  saveFailed: "সংরক্ষণ করা যায়নি।",
  savedMsg: "পরিমাণ-স্তর সংরক্ষিত হয়েছে।",
  saving: "সংরক্ষণ হচ্ছে…",
  saveBtn: "পরিমাণ-স্তর সংরক্ষণ করুন",
  reasonLabel: "পরিবর্তনের কারণ",
  reasonHelper: "মূল্য পরিবর্তনের কারণ আবশ্যক — অডিট লগে থাকবে।",
  reasonPlaceholder: "যেমন: ঈদ মৌসুমের পাইকারি স্তর",
  variantTiersHeading: "পণ্যভিত্তিক স্তর (নির্দিষ্ট ইউনিট মূল্য)",
  variantTiersEmptyTitle: "কোনো পণ্যে স্তর নেই",
  variantTiersEmptyDesc: "নিচে পণ্য খুঁজে যোগ করুন, তারপর পরিমাণ ও ইউনিট মূল্যের স্তর বসান।",
  searchLabel: "পণ্য / SKU খুঁজুন",
  searchPlaceholder: "SKU বা পণ্যের নাম লিখুন…",
  searching: "খোঁজা হচ্ছে…",
  noResults: "কোনো সক্রিয় পণ্য পাওয়া যায়নি।",
  alreadyAdded: "ইতিমধ্যে যোগ করা আছে",
  catalogueSuffix: "ক্যাটালগ {price}",
  variantMissing: "ভ্যারিয়েন্টটি আর পাওয়া যাচ্ছে না — সংরক্ষণের আগে সরিয়ে ফেলুন।",
  minQtyLabel: "কমপক্ষে পরিমাণ",
  unitPriceLabel: "ইউনিট মূল্য (টাকা)",
  addTierBtn: "স্তর যোগ করুন",
  removeBtn: "সরান",
  removeVariantBtn: "পণ্যটি সরান",
  globalHeading: "সব পণ্যের জন্য সাধারণ স্তর (ক্যাটালগের উপর % ছাড়)",
  globalDesc: "যে পণ্যে নির্দিষ্ট স্তর নেই বা যেখানে এই ছাড় বেশি, সেখানে প্রযোজ্য হবে — ক্রেতা সবসময় সবচেয়ে কম মূল্যটাই পাবেন।",
  globalEmpty: "কোনো সাধারণ স্তর নেই।",
  discountPctLabel: "ছাড় (%)",
  addGlobalBtn: "সাধারণ স্তর যোগ করুন",
  invalidRow: "প্রতিটি স্তরে পরিমাণ কমপক্ষে ২ এবং সঠিক মূল্য/ছাড় দিন; পরিমাণ বাড়লে মূল্য কমতে হবে এবং ছাড় বাড়তে হবে।",
  tierHint: "পরিমাণ কমপক্ষে ২ থেকে শুরু; পরিমাণ বাড়লে ইউনিট মূল্য কমতে হবে এবং ক্যাটালগ মূল্যের বেশি হতে পারবে না।",
  viewOnlyNote: "আপনার শুধু দেখার অনুমতি আছে — স্তর বদলাতে b2b.manage অনুমতি লাগবে।",
};

const en: typeof bn = {
  title: "Wholesale Quantity Tiers",
  desc: "Bigger quantities, lower unit price. A group override is the contract price and wins at any quantity; otherwise the buyer pays the lowest of quantity tier, group discount, or catalogue. The price snapshots into the quotation at RFQ/bulk submission by the line's total quantity; tiers never apply to retail checkout/POS.",
  loading: "Loading…",
  loadFailed: "Could not load quantity tiers.",
  serverUnreachable: "Server unreachable. Try again.",
  saveFailed: "Could not save.",
  savedMsg: "Quantity tiers saved.",
  saving: "Saving…",
  saveBtn: "Save quantity tiers",
  reasonLabel: "Reason for change",
  reasonHelper: "A reason is required for a pricing change — it goes to the audit log.",
  reasonPlaceholder: "e.g. Eid-season wholesale tiers",
  variantTiersHeading: "Per-product tiers (fixed unit price)",
  variantTiersEmptyTitle: "No product tiers yet",
  variantTiersEmptyDesc: "Search for a product below, add it, then set quantity and unit-price breaks.",
  searchLabel: "Search product / SKU",
  searchPlaceholder: "Type a SKU or product name…",
  searching: "Searching…",
  noResults: "No active product found.",
  alreadyAdded: "Already added",
  catalogueSuffix: "catalogue {price}",
  variantMissing: "This variant no longer exists — remove it before saving.",
  minQtyLabel: "Min quantity",
  unitPriceLabel: "Unit price (taka)",
  addTierBtn: "Add tier",
  removeBtn: "Remove",
  removeVariantBtn: "Remove product",
  globalHeading: "Global tiers for all products (% off catalogue)",
  globalDesc: "Applies where a product has no specific tier, or where this discount is deeper — the buyer always pays the lowest price.",
  globalEmpty: "No global tiers.",
  discountPctLabel: "Discount (%)",
  addGlobalBtn: "Add global tier",
  invalidRow: "Each tier needs a quantity of at least 2 and a valid price/discount; price must fall and discount must rise as quantity grows.",
  tierHint: "Quantities start at 2; unit price must fall as quantity rises and must not exceed the catalogue price.",
  viewOnlyNote: "You have view-only access — changing tiers needs the b2b.manage permission.",
};

const TIERS_STRINGS = { bn, en } as const;

interface VariantTier {
  minQty: number;
  unitPricePoisha: number;
}
interface GlobalTier {
  minQty: number;
  discountBps: number;
}
interface TiersDoc {
  variantTiers: Record<string, VariantTier[]>;
  globalTiers: GlobalTier[];
}
interface VariantOption {
  variantId: string;
  sku: string;
  productNameBn: string;
  productNameEn: string;
  cataloguePricePoisha: number;
  stock: number;
}
interface TiersResponse {
  data?: { tiers: TiersDoc; variants?: VariantOption[] };
  error?: { code?: string; message?: string; details?: unknown };
}

/** Draft rows keep raw input strings; conversion happens on save. */
interface DraftTierRow {
  minQty: string;
  priceTaka: string;
}
interface DraftGlobalRow {
  minQty: string;
  percent: string;
}

const inputCls =
  "tnum h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-brand-500";

function toDraft(doc: TiersDoc): {
  variantRows: Record<string, DraftTierRow[]>;
  globalRows: DraftGlobalRow[];
} {
  return {
    variantRows: Object.fromEntries(
      Object.entries(doc.variantTiers).map(([variantId, tiers]) => [
        variantId,
        tiers.map((t) => ({
          minQty: String(t.minQty),
          priceTaka: poishaToTakaInput(t.unitPricePoisha),
        })),
      ]),
    ),
    globalRows: doc.globalTiers.map((t) => ({
      minQty: String(t.minQty),
      percent: String(t.discountBps / 100),
    })),
  };
}

export function B2bTiersCard({ canManage = true }: { canManage?: boolean }) {
  const { locale } = useLocale();
  const s = pick(locale, TIERS_STRINGS);
  const [variantRows, setVariantRows] = useState<Record<string, DraftTierRow[]>>({});
  const [globalRows, setGlobalRows] = useState<DraftGlobalRow[]>([]);
  const [variantMeta, setVariantMeta] = useState<Map<string, VariantOption>>(new Map());
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const editDisabled = busy || !canManage;
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<VariantOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/v1/admin/b2b/tiers");
        const body = (await res.json().catch(() => ({}))) as TiersResponse;
        if (cancelled) return;
        if (!res.ok || !body.data) {
          setError(apiErrorText(body.error, locale, s.loadFailed));
          return;
        }
        const draft = toDraft(body.data.tiers);
        setVariantRows(draft.variantRows);
        setGlobalRows(draft.globalRows);
        setVariantMeta(new Map((body.data.variants ?? []).map((v) => [v.variantId, v])));
      } catch {
        if (!cancelled) setError(s.serverUnreachable);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (query.trim() === "") {
      setResults([]);
      setSearched(false);
      return;
    }
    const seq = ++requestSeq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      fetch(
        `/api/v1/admin/b2b/quotations/variant-search?q=${encodeURIComponent(query.trim())}`,
      )
        .then((res) => res.json().catch(() => ({})))
        .then((json: { data?: { variants?: VariantOption[] } }) => {
          if (requestSeq.current !== seq) return;
          setResults(json.data?.variants ?? []);
          setSearched(true);
        })
        .catch(() => {
          if (requestSeq.current !== seq) return;
          setResults([]);
          setSearched(true);
        })
        .finally(() => {
          if (requestSeq.current === seq) setSearching(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  function addVariant(option: VariantOption) {
    setVariantMeta((m) => new Map(m).set(option.variantId, option));
    setVariantRows((rows) =>
      rows[option.variantId]
        ? rows
        : { ...rows, [option.variantId]: [{ minQty: "10", priceTaka: "" }] },
    );
    setQuery("");
    setResults([]);
    setSearched(false);
  }

  function updateVariantRow(variantId: string, index: number, patch: Partial<DraftTierRow>) {
    setVariantRows((rows) => ({
      ...rows,
      [variantId]: (rows[variantId] ?? []).map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    }));
  }

  function buildDoc(): TiersDoc | null {
    const variantTiers: Record<string, VariantTier[]> = {};
    for (const [variantId, rows] of Object.entries(variantRows)) {
      const tiers: VariantTier[] = [];
      for (const row of rows) {
        const minQty = Number(row.minQty);
        const unitPricePoisha = takaToPoisha(row.priceTaka);
        if (!Number.isInteger(minQty) || minQty < 2 || unitPricePoisha === null || unitPricePoisha <= 0) {
          return null;
        }
        tiers.push({ minQty, unitPricePoisha });
      }
      tiers.sort((a, b) => a.minQty - b.minQty);
      for (let i = 1; i < tiers.length; i += 1) {
        const prev = tiers[i - 1] as VariantTier;
        const cur = tiers[i] as VariantTier;
        if (cur.minQty <= prev.minQty || cur.unitPricePoisha >= prev.unitPricePoisha) return null;
      }
      if (tiers.length > 0) variantTiers[variantId] = tiers;
    }
    const globalTiers: GlobalTier[] = [];
    for (const row of globalRows) {
      const minQty = Number(row.minQty);
      const percent = Number(row.percent);
      const discountBps = Math.round(percent * 100);
      if (
        !Number.isInteger(minQty) ||
        minQty < 2 ||
        !Number.isFinite(percent) ||
        discountBps < 1 ||
        discountBps > 10_000 ||
        Math.abs(percent * 100 - discountBps) > 1e-9
      ) {
        return null;
      }
      globalTiers.push({ minQty, discountBps });
    }
    globalTiers.sort((a, b) => a.minQty - b.minQty);
    for (let i = 1; i < globalTiers.length; i += 1) {
      const prev = globalTiers[i - 1] as GlobalTier;
      const cur = globalTiers[i] as GlobalTier;
      if (cur.minQty <= prev.minQty || cur.discountBps <= prev.discountBps) return null;
    }
    return { variantTiers, globalTiers };
  }

  async function save() {
    const doc = buildDoc();
    if (doc === null) {
      setError(s.invalidRow);
      setErrorDetails([]);
      return;
    }
    setBusy(true);
    setError(null);
    setErrorDetails([]);
    setMessage(null);
    try {
      const res = await fetch("/api/v1/admin/b2b/tiers", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tiers: doc, reason: reason.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as TiersResponse;
      if (!res.ok || !body.data) {
        setError(apiErrorText(body.error, locale, s.saveFailed));
        if (Array.isArray(body.error?.details)) {
          setErrorDetails(body.error.details.filter((x): x is string => typeof x === "string"));
        }
        return;
      }
      const draft = toDraft(body.data.tiers);
      setVariantRows(draft.variantRows);
      setGlobalRows(draft.globalRows);
      setReason("");
      setMessage(s.savedMsg);
    } catch {
      setError(s.serverUnreachable);
    } finally {
      setBusy(false);
    }
  }

  const variantIds = Object.keys(variantRows);

  return (
    <Card>
      <h3 className="font-display text-base font-semibold text-text-main">{s.title}</h3>
      <p className="mt-1 text-sm leading-6 text-text-muted">{s.desc}</p>
      {!canManage ? (
        <p className="mt-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-solid">
          {s.viewOnlyNote}
        </p>
      ) : null}

      {loading ? (
        <p className="mt-4 text-sm text-text-muted">{s.loading}</p>
      ) : (
        <div className="mt-4 space-y-6">
          <section>
            <h4 className="font-display text-sm font-semibold text-text-main">
              {s.variantTiersHeading}
            </h4>
            <p className="mt-1 text-xs text-text-muted">{s.tierHint}</p>
            {variantIds.length === 0 ? (
              <div className="mt-2">
                <EmptyState title={s.variantTiersEmptyTitle} description={s.variantTiersEmptyDesc} />
              </div>
            ) : (
              <ul className="mt-2 space-y-2">
                {variantIds.map((variantId) => {
                  const meta = variantMeta.get(variantId);
                  const rows = variantRows[variantId] ?? [];
                  return (
                    <li
                      key={variantId}
                      className="rounded-2xl border border-border/60 bg-surface-2 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm text-text-main">
                          <span className="font-mono font-medium">{meta?.sku ?? variantId}</span>{" "}
                          <span className="text-text-muted">
                            {meta
                              ? `${locale === "bn" ? meta.productNameBn : meta.productNameEn} · ${interpolate(s.catalogueSuffix, { price: formatPoisha(meta.cataloguePricePoisha) })}`
                              : s.variantMissing}
                          </span>
                        </p>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={editDisabled}
                          onClick={() =>
                            setVariantRows((r) => {
                              const next = { ...r };
                              delete next[variantId];
                              return next;
                            })
                          }
                        >
                          {s.removeVariantBtn}
                        </Button>
                      </div>
                      <ul className="mt-2 space-y-2">
                        {rows.map((row, index) => (
                          <li
                            key={index}
                            className="grid gap-2 sm:grid-cols-[160px_180px_auto] sm:items-end"
                          >
                            <label className="block">
                              <span className="mb-1 block text-xs font-medium text-text-muted">
                                {s.minQtyLabel}
                              </span>
                              <input
                                className={inputCls}
                                type="number"
                                min={2}
                                step={1}
                                inputMode="numeric"
                                value={row.minQty}
                                disabled={editDisabled}
                                onChange={(e) =>
                                  updateVariantRow(variantId, index, { minQty: e.target.value })
                                }
                              />
                            </label>
                            <label className="block">
                              <span className="mb-1 block text-xs font-medium text-text-muted">
                                {s.unitPriceLabel}
                              </span>
                              <input
                                className={inputCls}
                                type="text"
                                inputMode="decimal"
                                value={row.priceTaka}
                                disabled={editDisabled}
                                onChange={(e) =>
                                  updateVariantRow(variantId, index, { priceTaka: e.target.value })
                                }
                              />
                            </label>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={editDisabled}
                              onClick={() =>
                                setVariantRows((r) => ({
                                  ...r,
                                  [variantId]: (r[variantId] ?? []).filter((_, i) => i !== index),
                                }))
                              }
                            >
                              {s.removeBtn}
                            </Button>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={editDisabled}
                          onClick={() =>
                            setVariantRows((r) => ({
                              ...r,
                              [variantId]: [...(r[variantId] ?? []), { minQty: "", priceTaka: "" }],
                            }))
                          }
                        >
                          {s.addTierBtn}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="mt-3 space-y-2">
              <Input
                id="b2b-tiers-variant-search"
                label={s.searchLabel}
                placeholder={s.searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                disabled={editDisabled}
              />
              {searching ? <p className="text-sm text-text-muted">{s.searching}</p> : null}
              {!searching && searched && results.length === 0 ? (
                <p className="text-sm text-text-muted">{s.noResults}</p>
              ) : null}
              {results.length > 0 ? (
                <ul className="divide-y divide-border rounded-2xl border border-border/60">
                  {results.map((option) => {
                    const added = variantRows[option.variantId] !== undefined;
                    return (
                      <li key={option.variantId}>
                        <button
                          type="button"
                          disabled={editDisabled || added}
                          onClick={() => addVariant(option)}
                          className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm text-text-main hover:bg-surface-2 disabled:opacity-60"
                        >
                          <span>
                            <span className="font-mono">{option.sku}</span>{" "}
                            {locale === "bn" ? option.productNameBn : option.productNameEn}
                          </span>
                          <span className="text-text-muted">
                            {added
                              ? s.alreadyAdded
                              : interpolate(s.catalogueSuffix, {
                                  price: formatPoisha(option.cataloguePricePoisha),
                                })}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </section>

          <section>
            <h4 className="font-display text-sm font-semibold text-text-main">{s.globalHeading}</h4>
            <p className="mt-1 text-xs leading-5 text-text-muted">{s.globalDesc}</p>
            {globalRows.length === 0 ? (
              <p className="mt-2 text-sm text-text-muted">{s.globalEmpty}</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {globalRows.map((row, index) => (
                  <li
                    key={index}
                    className="grid gap-2 sm:grid-cols-[160px_180px_auto] sm:items-end"
                  >
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-text-muted">
                        {s.minQtyLabel}
                      </span>
                      <input
                        className={inputCls}
                        type="number"
                        min={2}
                        step={1}
                        inputMode="numeric"
                        value={row.minQty}
                        disabled={editDisabled}
                        onChange={(e) =>
                          setGlobalRows((r) =>
                            r.map((x, i) => (i === index ? { ...x, minQty: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-text-muted">
                        {s.discountPctLabel}
                      </span>
                      <input
                        className={inputCls}
                        type="text"
                        inputMode="decimal"
                        value={row.percent}
                        disabled={editDisabled}
                        onChange={(e) =>
                          setGlobalRows((r) =>
                            r.map((x, i) => (i === index ? { ...x, percent: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={editDisabled}
                      onClick={() => setGlobalRows((r) => r.filter((_, i) => i !== index))}
                    >
                      {s.removeBtn}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-2">
              <Button
                size="sm"
                variant="outline"
                disabled={editDisabled}
                onClick={() => setGlobalRows((r) => [...r, { minQty: "", percent: "" }])}
              >
                {s.addGlobalBtn}
              </Button>
            </div>
          </section>

          <Input
            id="b2b-tiers-reason"
            name="b2b-tiers-reason"
            label={s.reasonLabel}
            helper={s.reasonHelper}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={s.reasonPlaceholder}
            required
            disabled={editDisabled}
          />

          {error ? (
            <div className="rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
              <p>{error}</p>
              {errorDetails.length > 0 ? (
                <ul className="mt-1 list-disc pl-5">
                  {errorDetails.map((detail) => (
                    <li key={detail}>{detail}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {message ? (
            <p className="rounded-xl border border-success-solid/30 bg-success-soft px-3 py-2 text-sm text-success-solid">
              {message}
            </p>
          ) : null}

          <div className="flex justify-end">
            <Button onClick={save} disabled={editDisabled || reason.trim() === ""}>
              {busy ? s.saving : s.saveBtn}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
