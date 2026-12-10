"use client";
import Link from "next/link";

// CRM — REAL data from GET /api/v1/admin/customers (Prisma-backed;
// aggregates computed from the Order table server-side). Phone is masked
// by the API for viewers without customers.view_full_phone, and this
// page masks again on display. An empty DB shows an honest empty state.
//
// Presentation (Design Refresh R3): PageHeader + filter card, token
// table with selected-row state, profile card. Wave 2A (doc 36 A4):
// the profile tabs (Orders / Addresses / Wallet & points / Notes /
// Activity) and quick actions (Call / SMS / WhatsApp / Block /
// Add note / Add tag) are WIRED — tabs read the customer detail +
// profile APIs, actions POST to the per-customer action routes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Customer, Order } from "../../../src/orders/types";
import { customerAovPoisha, customerSuccessRate, displayPhone } from "../../../src/orders/customer";
import { formatBdt } from "../../../src/checkout/pricing";
import { apiErrorText } from "../../../src/admin/api-error";
import { PageHeader } from "@/admin-shell/PageHeader";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { DataTableSkeleton } from "@/components/ui/table";
import { CustomFieldsPanel } from "@/components/admin/custom-fields-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ColumnPicker,
  SavedViewsBar,
  useHiddenColumns,
  useSavedViews,
  type SavedView,
} from "../../../src/admin/table-prefs";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import { CUSTOMER_STRINGS } from "./strings";

type LoadState = "loading" | "error" | "ready";

/* Wave 2A profile-tab payloads (mirror src/customers/crm.ts views). */
type ProfileTabKey = "orders" | "addresses" | "wallet" | "notes" | "activity";
interface ProfileAddress {
  id: string;
  label: string | null;
  division: string;
  district: string;
  upazila: string;
  union: string | null;
  addressLine: string;
  isDefault: boolean;
}
interface ProfileNote {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: string;
}
type ProfileActivity =
  | { kind: "audit"; at: string; action: string; reason: string | null }
  | { kind: "order_status"; at: string; orderNo: string; orderId: string; from: string | null; to: string; reason: string | null };
interface ProfileExtras {
  addresses: ProfileAddress[];
  wallet: {
    availablePoints: number;
    lifetimeEarnedPoints: number;
    tierNameBn: string;
    tierNameEn: string;
    recentEntries: { id: string; type: string; points: number; reason: string | null; orderId: string | null; createdAt: string }[];
  };
  notes: ProfileNote[];
  activity: ProfileActivity[];
}

/* Table v2 remainder: client-side sort (name / orders / success rate /
 * LTV) + saved views (search + sort) + column visibility, persisted
 * per staff user in localStorage (see src/admin/table-prefs.tsx).
 * Every desktop-table column except the customer name can be hidden. */
type CustomerSortKey = "name" | "orders" | "success" | "ltv";
type CustomerSort = { key: CustomerSortKey; dir: "asc" | "desc" };
interface CustomerViewState {
  search: string;
  sort: CustomerSort | null;
}
const CUSTOMER_HIDEABLE_KEYS = ["phone", "orders", "success", "ltv", "aov", "tags"] as const;

function SortTh({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: CustomerSortKey;
  sort: CustomerSort | null;
  onSort: (key: CustomerSortKey) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CUSTOMER_STRINGS);
  const active = sort?.key === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted"
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        aria-label={interpolate(s.sortByAria, { label })}
        className={`flex items-center gap-1 transition motion-fast hover:text-brand-700 dark:hover:text-brand-300 ${active ? "text-brand-700 dark:text-brand-300" : ""}`}
      >
        {label}
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`h-3.5 w-3.5 ${active ? "" : "opacity-40"} ${active && sort.dir === "asc" ? "rotate-180" : ""}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
    </th>
  );
}

export default function AdminCustomersPage() {
  const { locale, t } = useLocale();
  const s = pick(locale, CUSTOMER_STRINGS);
  const profileTabs: { key: ProfileTabKey; label: string }[] = [
    { key: "orders", label: s.tabOrders },
    { key: "addresses", label: s.tabAddresses },
    { key: "wallet", label: s.tabWallet },
    { key: "notes", label: s.tabNotes },
    { key: "activity", label: s.tabActivity },
  ];
  const pickerColumns = [
    { key: "phone", label: s.colPhoneMasked },
    { key: "orders", label: s.colOrders },
    { key: "success", label: s.colSuccessRate },
    { key: "ltv", label: s.colLtv },
    { key: "aov", label: s.colAov },
    { key: "tags", label: s.colTags },
  ] as const;
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [total, setTotal] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CustomerSort | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const customerViews = useSavedViews<CustomerViewState>("customers");
  const customerCols = useHiddenColumns("customers", CUSTOMER_HIDEABLE_KEYS);

  /* ---- Wave 2A: profile tabs + quick actions state ---- */
  const [activeTab, setActiveTab] = useState<ProfileTabKey>("orders");
  const [detailOrders, setDetailOrders] = useState<Order[] | null>(null);
  const [profile, setProfile] = useState<ProfileExtras | null>(null);
  const [profileState, setProfileState] = useState<LoadState>("loading");
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [smsOpen, setSmsOpen] = useState(false);
  const [smsText, setSmsText] = useState("");
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsFeedback, setSmsFeedback] = useState("");
  const [tagText, setTagText] = useState("");
  const [tagBusy, setTagBusy] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockReason, setBlockReason] = useState("");
  const [blockBusy, setBlockBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const noteInputRef = useRef<HTMLTextAreaElement>(null);

  function toggleSort(key: CustomerSortKey) {
    setSort((prev) => {
      if (prev?.key !== key) return { key, dir: key === "name" ? "asc" : "desc" };
      return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
    });
  }

  function applyCustomerView(view: SavedView<CustomerViewState>) {
    const s = view.state;
    setSearch(typeof s?.search === "string" ? s.search : "");
    const savedSort = s?.sort;
    setSort(
      savedSort && (["name", "orders", "success", "ltv"] as string[]).includes(savedSort.key)
        ? { key: savedSort.key, dir: savedSort.dir === "asc" ? "asc" : "desc" }
        : null,
    );
  }

  const load = useCallback(async (initialSearch: string) => {
    setLoadState("loading");
    try {
      const qs = new URLSearchParams({ pageSize: "100" });
      if (initialSearch) qs.set("search", initialSearch);
      const res = await fetch(`/api/v1/admin/customers?${qs.toString()}`);
      const body = (await res.json().catch(() => null)) as
        | { data?: Customer[]; meta?: { total?: number }; error?: { code: string; message: string } }
        | null;
      if (res.ok && body && "data" in body && body.data) {
        setCustomers(body.data);
        setTotal(body.meta?.total ?? body.data.length);
        setSelectedId((prev) => prev ?? body.data![0]?.id ?? null);
        setLoadState("ready");
      } else {
        setLoadError(
          body && "error" in body && body.error ? apiErrorText(body.error, locale, `HTTP ${res.status}`) : `HTTP ${res.status}`,
        );
        setLoadState("error");
      }
    } catch {
      setLoadError(s.networkError);
      setLoadState("error");
    }
  }, [s, locale]);

  useEffect(() => {
    // ?search= lands here from the command palette's customer links.
    const initial = new URLSearchParams(window.location.search).get("search") ?? "";
    setSearch(initial);
    void load(initial);
  }, [load]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = !needle
      ? customers
      : customers.filter(
          (c) => c.name.toLowerCase().includes(needle) || c.tags.some((t) => t.toLowerCase().includes(needle)),
        );
    if (!sort) return filtered;
    const mul = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sort.key === "name") return a.name.localeCompare(b.name) * mul;
      if (sort.key === "orders") return (a.totalOrders - b.totalOrders) * mul;
      if (sort.key === "success") return (customerSuccessRate(a) - customerSuccessRate(b)) * mul;
      return (a.lifetimeValuePoisha - b.lifetimeValuePoisha) * mul;
    });
  }, [customers, search, sort]);

  const selected = visible.find((c) => c.id === selectedId) ?? visible[0];
  const selectedIdForFetch = selected?.id ?? null;

  /* Wave 2A: load the selected customer's orders (existing detail API)
   * + profile extras (addresses / wallet / notes / activity) whenever
   * the selection changes. Stale responses are dropped via `alive`. */
  useEffect(() => {
    if (!selectedIdForFetch) return;
    let alive = true;
    setProfileState("loading");
    setDetailOrders(null);
    setProfile(null);
    setNoteText("");
    setSmsOpen(false);
    setSmsText("");
    setSmsFeedback("");
    setTagText("");
    setBlockOpen(false);
    setBlockReason("");
    setActionError("");
    setActiveTab("orders");
    void (async () => {
      try {
        const [detailRes, profileRes] = await Promise.all([
          fetch(`/api/v1/admin/customers/${selectedIdForFetch}`),
          fetch(`/api/v1/admin/customers/${selectedIdForFetch}/profile`),
        ]);
        const detailBody = (await detailRes.json().catch(() => null)) as { data?: { orders?: Order[] } } | null;
        const profileBody = (await profileRes.json().catch(() => null)) as { data?: ProfileExtras } | null;
        if (!alive) return;
        if (detailRes.ok && detailBody?.data?.orders) setDetailOrders(detailBody.data.orders);
        if (profileRes.ok && profileBody?.data) {
          setProfile(profileBody.data);
          setProfileState("ready");
        } else {
          setProfileState("error");
        }
      } catch {
        if (alive) setProfileState("error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [selectedIdForFetch]);

  function patchSelectedCustomer(patch: Partial<Customer>) {
    if (!selectedIdForFetch) return;
    setCustomers((prev) => prev.map((c) => (c.id === selectedIdForFetch ? { ...c, ...patch } : c)));
  }

  async function postAction(path: string, body: unknown): Promise<{ ok: boolean; body: { data?: Record<string, unknown>; error?: { message: string } } | null }> {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const parsed = (await res.json().catch(() => null)) as { data?: Record<string, unknown>; error?: { message: string } } | null;
      return { ok: res.ok, body: parsed };
    } catch {
      return { ok: false, body: null };
    }
  }

  async function handleAddNote() {
    if (!selectedIdForFetch || noteText.trim() === "" || noteBusy) return;
    setNoteBusy(true);
    setActionError("");
    const res = await postAction(`/api/v1/admin/customers/${selectedIdForFetch}/notes`, { text: noteText.trim() });
    setNoteBusy(false);
    if (res.ok && res.body?.data && Array.isArray(res.body.data.notes)) {
      const notes = res.body.data.notes as ProfileNote[];
      setProfile((prev) => (prev ? { ...prev, notes } : prev));
      setNoteText("");
      // The add also lands in the audit log — refresh activity lazily
      // next time the customer is re-selected.
    } else {
      setActionError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function handleAddTag() {
    if (!selectedIdForFetch || tagText.trim() === "" || tagBusy) return;
    setTagBusy(true);
    setActionError("");
    const res = await postAction(`/api/v1/admin/customers/${selectedIdForFetch}/tags`, { tag: tagText.trim() });
    setTagBusy(false);
    if (res.ok && res.body?.data && Array.isArray(res.body.data.tags)) {
      patchSelectedCustomer({ tags: res.body.data.tags as string[] });
      setTagText("");
    } else {
      setActionError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function handleRemoveTag(tag: string) {
    if (!selectedIdForFetch || tagBusy) return;
    setTagBusy(true);
    setActionError("");
    try {
      const res = await fetch(`/api/v1/admin/customers/${selectedIdForFetch}/tags?tag=${encodeURIComponent(tag)}`, { method: "DELETE" });
      const parsed = (await res.json().catch(() => null)) as { data?: { tags?: string[] }; error?: { message: string } } | null;
      if (res.ok && parsed?.data?.tags) patchSelectedCustomer({ tags: parsed.data.tags });
      else setActionError(apiErrorText(parsed?.error, locale, s.actionFailed));
    } catch {
      setActionError(s.actionFailed);
    }
    setTagBusy(false);
  }

  async function handleBlockToggle() {
    if (!selectedIdForFetch || blockBusy) return;
    const target = selected ? !selected.blocked : true;
    if (target && !blockOpen) {
      setBlockOpen(true);
      return;
    }
    if (target && blockReason.trim() === "") {
      setActionError(s.blockReasonPrompt);
      return;
    }
    setBlockBusy(true);
    setActionError("");
    const res = await postAction(`/api/v1/admin/customers/${selectedIdForFetch}/block`, {
      blocked: target,
      ...(target ? { reason: blockReason.trim() } : {}),
    });
    setBlockBusy(false);
    if (res.ok) {
      patchSelectedCustomer({ blocked: target });
      setBlockOpen(false);
      setBlockReason("");
    } else {
      setActionError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function handleSendSms() {
    if (!selectedIdForFetch || smsText.trim() === "" || smsBusy) return;
    setSmsBusy(true);
    setSmsFeedback("");
    setActionError("");
    const res = await postAction(`/api/v1/admin/customers/${selectedIdForFetch}/sms`, { message: smsText.trim() });
    setSmsBusy(false);
    if (res.ok && res.body?.data) {
      setSmsFeedback(interpolate(s.smsSentOk, { status: String(res.body.data.status ?? "") }));
      setSmsText("");
    } else {
      setActionError(apiErrorText(res.body?.error, locale, s.smsFailed));
    }
  }

  return (
    <main>
      <PageHeader
        title={s.title}
        subtitle={interpolate(s.description, { total })}
        actions={
          <Button variant="outline" onClick={() => void load(search)}>
            {s.refresh}
          </Button>
        }
      />

      <Card className="mb-4">
        <div className="relative max-w-md">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-subtle">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={s.searchPlaceholder}
            aria-label={s.searchAria}
            className="h-11 w-full rounded-xl border border-border/60 bg-card pl-9 pr-3 text-sm shadow-xs outline-none transition duration-fast ease-smooth focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 pt-3">
          <SavedViewsBar<CustomerViewState>
            views={customerViews.views}
            ready={customerViews.ready}
            currentState={{ search, sort }}
            onApply={applyCustomerView}
            onSave={customerViews.saveView}
            onDelete={customerViews.deleteView}
          />
          <span className="ml-auto">
            <ColumnPicker
              columns={pickerColumns}
              hidden={customerCols.hidden}
              onToggle={customerCols.toggleColumn}
              ready={customerCols.ready}
            />
          </span>
        </div>
        <p className="mt-2 text-caption leading-relaxed text-text-subtle">{pick(locale, ADMIN_STRINGS).tpStorageNote}</p>
      </Card>

      {loadState === "loading" && (
        <div role="status" aria-label={s.loadingAria}>
          <DataTableSkeleton columns={6} rows={4} />
          <p className="mt-3 text-small text-text-muted">{s.loadingText}</p>
        </div>
      )}

      {loadState === "error" && (
        <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft p-5 shadow-xs">
          <p className="font-display font-semibold text-danger">{s.loadFailedTitle}</p>
          <p className="mt-1 text-small text-danger">{loadError}</p>
          <Button variant="outline" className="mt-4 bg-card" onClick={() => void load(search)}>
            {s.tryAgain}
          </Button>
        </div>
      )}

      {loadState === "ready" && visible.length === 0 && (
        <div role="status">
          <EmptyState title={s.emptyTitle} description={s.emptyText}>
            {search.trim() !== "" && (
              <Button variant="outline" className="mt-5" onClick={() => setSearch("")}>
                {s.clearSearch}
              </Button>
            )}
          </EmptyState>
        </div>
      )}

      {loadState === "ready" && visible.length > 0 && (
        <>
        {/* Desktop table — hidden under md (card list below takes over,
         *  so a 360px screen never scrolls sideways). */}
        <div className="hidden overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs md:block">
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="bg-surface-2/80 text-left">
                <SortTh label={t.name} sortKey="name" sort={sort} onSort={toggleSort} />
                {customerCols.isVisible("phone") ? (
                  <th scope="col" className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colPhoneMasked}</th>
                ) : null}
                {customerCols.isVisible("orders") ? (
                  <SortTh label={s.colOrders} sortKey="orders" sort={sort} onSort={toggleSort} />
                ) : null}
                {customerCols.isVisible("success") ? (
                  <SortTh label={s.colSuccessRate} sortKey="success" sort={sort} onSort={toggleSort} />
                ) : null}
                {customerCols.isVisible("ltv") ? (
                  <SortTh label={s.colLtv} sortKey="ltv" sort={sort} onSort={toggleSort} />
                ) : null}
                {customerCols.isVisible("aov") ? (
                  <th scope="col" className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colAov}</th>
                ) : null}
                {customerCols.isVisible("tags") ? (
                  <th scope="col" className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colTags}</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => {
                const isSelected = selected?.id === c.id;
                return (
                  <tr
                    key={c.id}
                    onClick={() => setSelectedId(c.id)}
                    aria-selected={isSelected}
                    className={`cursor-pointer border-t border-border/60 transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60 ${isSelected ? "bg-brand-soft" : ""}`}
                  >
                    <td className="px-4 py-3">
                      <span className="font-medium leading-snug">{c.name}</span>
                      {c.blocked ? <span className="ml-2 inline-flex"><Badge tone="danger">{s.blocked}</Badge></span> : null}
                    </td>
                    {customerCols.isVisible("phone") ? (
                      <td className="px-4 py-3 font-mono text-small tabular-nums text-text-muted">{displayPhone(c.phone, false)}</td>
                    ) : null}
                    {customerCols.isVisible("orders") ? (
                      <td className="px-4 py-3 font-mono tabular-nums">{c.totalOrders}</td>
                    ) : null}
                    {customerCols.isVisible("success") ? (
                      <td className="px-4 py-3 font-mono tabular-nums">{customerSuccessRate(c)}%</td>
                    ) : null}
                    {customerCols.isVisible("ltv") ? (
                      <td className="px-4 py-3 font-mono font-semibold tabular-nums">{formatBdt(c.lifetimeValuePoisha)}</td>
                    ) : null}
                    {customerCols.isVisible("aov") ? (
                      <td className="px-4 py-3 font-mono tabular-nums">{formatBdt(customerAovPoisha(c))}</td>
                    ) : null}
                    {customerCols.isVisible("tags") ? (
                      <td className="px-4 py-3">
                        {c.tags.length > 0 ? (
                          <span className="flex flex-wrap gap-1">
                            {c.tags.map((t) => <Badge key={t} tone="brand">{t}</Badge>)}
                          </span>
                        ) : (
                          <span className="text-text-subtle">—</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile card list (under md) — tap selects the customer, same
         *  as tapping a table row on desktop. */}
        <div className="space-y-3 md:hidden">
          {visible.map((c) => {
            const isSelected = selected?.id === c.id;
            return (
              <article
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                aria-selected={isSelected}
                className={`cursor-pointer rounded-2xl border border-border/60 bg-card p-4 shadow-xs transition duration-fast ease-smooth ${isSelected ? "bg-brand-soft ring-1 ring-brand-300" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate font-medium leading-snug">{c.name}</p>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {c.blocked ? <Badge tone="danger">{s.blocked}</Badge> : null}
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-text-subtle">
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </span>
                </div>
                <p className="mt-1 font-mono text-small tabular-nums text-text-muted">{displayPhone(c.phone, false)}</p>
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-center">
                  <span>
                    <span className="block text-caption text-text-subtle">{s.colOrders}</span>
                    <span className="font-mono font-semibold tabular-nums">{c.totalOrders}</span>
                  </span>
                  <span>
                    <span className="block text-caption text-text-subtle">{s.colSuccessRate}</span>
                    <span className="font-mono font-semibold tabular-nums">{customerSuccessRate(c)}%</span>
                  </span>
                  <span>
                    <span className="block text-caption text-text-subtle">{s.colTotalPurchases}</span>
                    <span className="font-mono font-semibold tabular-nums">{formatBdt(c.lifetimeValuePoisha)}</span>
                  </span>
                </div>
                {c.tags.length > 0 ? (
                  <p className="mt-3 flex flex-wrap gap-1">
                    {c.tags.map((t) => <Badge key={t} tone="brand">{t}</Badge>)}
                  </p>
                ) : null}
              </article>
            );
          })}
        </div>
        </>
      )}

      {loadState === "ready" && selected && (
        <Card className="mt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-h3 font-semibold">{selected.name} — {s.profileWord}</h2>
              <p className="mt-1 text-small text-text-muted">
                {t.phone}: <span className="font-mono tabular-nums">{displayPhone(selected.phone, false)}</span>{" "}
                {s.phonePermissionNote}
              </p>
            </div>
            {selected.blocked ? <Badge tone="danger">{s.blocked}</Badge> : <Badge tone="success">{s.active}</Badge>}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: s.statDelivered, value: String(selected.deliveredOrders) },
              { label: s.statCancelled, value: String(selected.cancelledOrders) },
              { label: s.statReturned, value: String(selected.returnedOrders) },
              { label: s.statLastOrder, value: selected.lastOrderAt ?? "—" },
            ].map((s) => (
              <div key={s.label} className="rounded-xl bg-surface-2 px-3.5 py-3">
                <p className="text-caption font-medium text-text-muted">{s.label}</p>
                <p className="mt-0.5 truncate font-mono text-h3 font-bold tabular-nums">{s.value}</p>
              </div>
            ))}
          </div>

          {/* Wave 2A quick actions — Call/WhatsApp need the FULL number:
              while the API-masked phone contains "*", they stay
              disabled with the reason shown (permission rule). */}
          <div className="mt-5 border-t border-border/60 pt-4">
            <p className="flex flex-wrap items-center gap-1.5 text-small">
              <span className="mr-1 font-medium text-text-muted">{s.quickActionsLabel}</span>
              {selected.phone.includes("*") ? (
                <>
                  <Button variant="outline" size="sm" disabled>{s.quickCall}</Button>
                  <Button variant="outline" size="sm" disabled>{s.quickWhatsapp}</Button>
                </>
              ) : (
                <>
                  <a
                    href={`tel:${selected.phone}`}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border-strong bg-card px-3 text-xs font-semibold shadow-xs transition hover:bg-surface-2"
                  >
                    {s.quickCall}
                  </a>
                  <a
                    href={`https://wa.me/${selected.phone.replace(/\D/g, "")}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border-strong bg-card px-3 text-xs font-semibold shadow-xs transition hover:bg-surface-2"
                  >
                    {s.quickWhatsapp}
                  </a>
                </>
              )}
              <Button variant="outline" size="sm" onClick={() => setSmsOpen((v) => !v)}>{s.quickSms}</Button>
              <Button variant="outline" size="sm" onClick={() => void handleBlockToggle()} disabled={blockBusy}>
                {blockBusy ? s.working : selected.blocked ? s.quickUnblock : s.quickBlock}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setActiveTab("notes");
                  requestAnimationFrame(() => noteInputRef.current?.focus());
                }}
              >
                {s.quickNote}
              </Button>
            </p>
            {selected.phone.includes("*") && (
              <p className="mt-2 text-caption text-text-subtle">{s.phoneMaskedActionNote}</p>
            )}

            {smsOpen && (
              <div className="mt-3 rounded-xl bg-surface-2 p-3.5">
                <p className="text-small font-medium">{s.smsTitle}</p>
                <textarea
                  value={smsText}
                  onChange={(e) => setSmsText(e.target.value)}
                  placeholder={s.smsPlaceholder}
                  rows={3}
                  maxLength={1000}
                  className="mt-2 w-full rounded-lg border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
                <div className="mt-2 flex items-center gap-2">
                  <Button size="sm" onClick={() => void handleSendSms()} disabled={smsBusy || smsText.trim() === ""}>
                    {smsBusy ? s.smsSending : s.smsSend}
                  </Button>
                  {smsFeedback && <span className="text-caption text-success-solid">{smsFeedback}</span>}
                </div>
              </div>
            )}

            {blockOpen && !selected.blocked && (
              <div className="mt-3 rounded-xl bg-danger-soft p-3.5">
                <input
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  placeholder={s.blockReasonPrompt}
                  maxLength={500}
                  className="h-10 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="destructive" onClick={() => void handleBlockToggle()} disabled={blockBusy || blockReason.trim() === ""}>
                    {blockBusy ? s.working : s.blockConfirm}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setBlockOpen(false)}>{s.cancel}</Button>
                </div>
              </div>
            )}

            {/* Add tag (quick action) — writes Customer.tags via API. */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-small font-medium text-text-muted">{s.quickTag}:</span>
              {selected.tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1">
                  <Badge tone="brand">{tag}</Badge>
                  <button
                    type="button"
                    aria-label={interpolate(s.tagRemoveAria, { tag })}
                    onClick={() => void handleRemoveTag(tag)}
                    disabled={tagBusy}
                    className="text-text-subtle transition hover:text-danger"
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                value={tagText}
                onChange={(e) => setTagText(e.target.value)}
                placeholder={s.tagPlaceholder}
                maxLength={40}
                className="h-9 w-40 rounded-lg border border-border/60 bg-card px-2.5 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              />
              <Button size="sm" variant="outline" onClick={() => void handleAddTag()} disabled={tagBusy || tagText.trim() === ""}>
                {s.tagAdd}
              </Button>
            </div>

            {actionError && (
              <p role="alert" className="mt-3 text-small text-danger">{actionError}</p>
            )}
          </div>

          {/* Wave 2A profile tabs — real data from the detail + profile APIs. */}
          <div className="mt-5 border-t border-border/60 pt-4">
            <div role="tablist" aria-label={s.tabsLabel} className="flex flex-wrap gap-1.5">
              {profileTabs.map((tab) => (
                <button
                  key={tab.key}
                  role="tab"
                  aria-selected={activeTab === tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`rounded-full px-3 py-1.5 text-caption font-medium transition ${
                    activeTab === tab.key
                      ? "bg-brand-600 text-white"
                      : "border border-border/60 text-text-muted hover:bg-surface-2"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {profileState === "loading" && activeTab !== "orders" && (
              <p className="mt-4 text-small text-text-muted">{s.loadingProfile}</p>
            )}
            {profileState === "error" && activeTab !== "orders" && (
              <p role="alert" className="mt-4 text-small text-danger">{s.profileLoadFailed}</p>
            )}

            {activeTab === "orders" && (
              <div className="mt-4">
                {detailOrders === null ? (
                  <p className="text-small text-text-muted">{s.loadingProfile}</p>
                ) : detailOrders.length === 0 ? (
                  <p className="text-small text-text-muted">{s.ordersEmpty}</p>
                ) : (
                  <ul className="divide-y divide-border/60">
                    {detailOrders.slice(0, 20).map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <Link href={`/admin/orders/${o.id}`} className="font-mono font-medium text-brand-700 dark:text-brand-300 hover:underline">{o.orderNo}</Link>
                        <Badge tone="neutral">{o.status}</Badge>
                        <span className="font-mono tabular-nums">{formatBdt(o.totalPoisha)}</span>
                        <span className="text-text-subtle">{o.createdAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {activeTab === "addresses" && profileState === "ready" && profile && (
              <div className="mt-4">
                {profile.addresses.length === 0 ? (
                  <p className="text-small text-text-muted">{s.addressesEmpty}</p>
                ) : (
                  <ul className="space-y-2">
                    {profile.addresses.map((a) => (
                      <li key={a.id} className="rounded-xl bg-surface-2 px-3.5 py-3 text-small">
                        <span className="font-medium">{a.label ?? a.district}</span>
                        {a.isDefault && <span className="ml-2 inline-flex"><Badge tone="success">{s.defaultAddress}</Badge></span>}
                        <span className="mt-0.5 block text-text-muted">
                          {a.addressLine}, {a.upazila}, {a.district}, {a.division}
                          {a.union ? ` — ${a.union}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {activeTab === "wallet" && profileState === "ready" && profile && (
              <div className="mt-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.walletAvailable}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">{profile.wallet.availablePoints}</p>
                  </div>
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.walletLifetime}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">{profile.wallet.lifetimeEarnedPoints}</p>
                  </div>
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.walletTier}</p>
                    <p className="mt-0.5 font-display text-h3 font-bold">{locale === "bn" ? profile.wallet.tierNameBn : profile.wallet.tierNameEn}</p>
                  </div>
                </div>
                {profile.wallet.recentEntries.length === 0 ? (
                  <p className="mt-3 text-small text-text-muted">{s.walletEmpty}</p>
                ) : (
                  <ul className="mt-3 divide-y divide-border/60">
                    {profile.wallet.recentEntries.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <Badge tone="neutral">{e.type}</Badge>
                        <span className="font-mono tabular-nums">{e.points > 0 ? `+${e.points}` : e.points} {s.pointsUnit}</span>
                        {e.reason && <span className="text-text-muted">{e.reason}</span>}
                        <span className="text-text-subtle">{e.createdAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {activeTab === "notes" && profileState === "ready" && profile && (
              <div className="mt-4">
                <textarea
                  ref={noteInputRef}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder={s.notePlaceholder}
                  rows={3}
                  maxLength={2000}
                  className="w-full rounded-lg border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
                <Button size="sm" className="mt-2" onClick={() => void handleAddNote()} disabled={noteBusy || noteText.trim() === ""}>
                  {noteBusy ? s.noteSaving : s.noteAdd}
                </Button>
                {profile.notes.length === 0 ? (
                  <p className="mt-3 text-small text-text-muted">{s.notesEmpty}</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {profile.notes.map((n) => (
                      <li key={n.id} className="rounded-xl bg-surface-2 px-3.5 py-3 text-small">
                        <p>{n.text}</p>
                        <p className="mt-1 text-caption text-text-subtle">{n.authorName} — {n.createdAt.slice(0, 16).replace("T", " ")}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {activeTab === "activity" && profileState === "ready" && profile && (
              <div className="mt-4">
                <p className="text-caption text-text-subtle">{s.activitySourceNote}</p>
                {profile.activity.length === 0 ? (
                  <p className="mt-2 text-small text-text-muted">{s.activityEmpty}</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border/60">
                    {profile.activity.map((item, i) => (
                      <li key={`${item.kind}-${item.at}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <span className="text-text-subtle">{item.at.slice(0, 16).replace("T", " ")}</span>
                        {item.kind === "audit" ? (
                          <span className="font-mono">{item.action}</span>
                        ) : (
                          <Link href={`/admin/orders/${item.orderId}`} className="text-brand-700 dark:text-brand-300 hover:underline">
                            {interpolate(s.activityOrderStatus, { orderNo: item.orderNo, from: item.from ?? "—", to: item.to })}
                          </Link>
                        )}
                        {item.reason && <span className="text-text-muted">{item.reason}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </Card>
      )}

      {/* Merchant custom fields (ADV-26, wave 53) — self-fetching;
          renders nothing until customer fields are defined in
          /admin/webhooks, so this page is unchanged by default. */}
      {loadState === "ready" && selected && (
        <div className="mt-5">
          <CustomFieldsPanel entity="customer" entityId={selected.id} />
        </div>
      )}
    </main>
  );
}
