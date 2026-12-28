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

/* CRM W3 360° profile payloads (mirror src/customers/crm.ts views). */
type ProfileTabKey =
  | "orders" | "risk" | "inbox" | "calls" | "support"
  | "addresses" | "wallet" | "referral" | "consent" | "notes" | "activity";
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
  authorId: string | null;
  authorName: string;
  text: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}
type ProfileActivity =
  | { kind: "audit"; at: string; action: string; reason: string | null }
  | { kind: "order_status"; at: string; orderNo: string; orderId: string; from: string | null; to: string; reason: string | null };
interface FraudSnapshot {
  score: number;
  level: string;
  action: string;
  assessedAt: string;
  reasons: { signal: string; labelBn: string; labelEn: string; points: number; detail: string }[];
}
interface ProfileExtras {
  addresses: ProfileAddress[];
  wallet: {
    loyaltyEnabled: boolean;
    availablePoints: number;
    lifetimeEarnedPoints: number;
    tierNameBn: string;
    tierNameEn: string;
    recentEntries: { id: string; type: string; points: number; reason: string | null; orderId: string | null; createdAt: string }[];
    storeCreditBalancePoisha: number;
    storeCreditEntries: { id: string; deltaPoisha: number; balanceAfterPoisha: number; reason: string; refType: string | null; refId: string | null; createdAt: string }[];
    canAdjustStoreCredit: boolean;
    canAdjustPoints: boolean;
  };
  notes: ProfileNote[];
  activity: ProfileActivity[];
  risk: {
    level: "Low" | "Medium" | "High" | "Unknown";
    levelSource: string;
    blocked: boolean;
    blacklistReason: string | null;
    fraudListEntries: { id: string; listType: string; entryType: string; source: string | null; reason: string | null; createdAt: string }[];
    successRatePercent: number | null;
    deliveredOrders: number;
    cancelledOrders: number;
    returnedOrders: number;
    totalOrders: number;
    codReturnRatePercent: number | null;
    codCompletedOrders: number;
    codReturnedOrders: number;
    latestAssessment: (FraudSnapshot & { orderNo: string; orderId: string }) | null;
    flaggedOrders: { id: string; orderNo: string; status: string; totalPoisha: number; riskScore: number; createdAt: string; fraud: FraudSnapshot | null }[];
    duplicateSignals: { count: number; lastAt: string | null; assessedOrders: number };
  };
  inbox: { id: string; channel: string; status: string; customerName: string | null; lastMessageAt: string; matchedBy: "customer" | "phone" }[];
  callTasks: { id: string; kind: string; status: string; attempts: number; orderId: string | null; note: string | null; callbackAt: string | null; createdAt: string; matchedBy: "customer" | "phone" }[];
  tickets: { id: string; subject: string; status: string; orderId: string | null; createdAt: string; updatedAt: string }[];
  reviews: { id: string; productId: string; productNameBn: string | null; productNameEn: string | null; rating: number; title: string | null; status: string; createdAt: string }[];
  crossLinks: { kind: "b2b" | "reseller" | "vendor" | "affiliate"; id: string; name: string; status: string; matchedBy: "phone" | "email"; href: string }[];
  referral: {
    referralCode: string | null;
    referred: { customerId: string; name: string; phoneMasked: string; status: string; referrerRewardPoints: number; createdAt: string; qualifiedAt: string | null }[];
    earnedRewardPoints: number;
    pendingCount: number;
  };
  consent: { sms: boolean; email: boolean; whatsapp: boolean; push: boolean; source: string | null; updatedAt: string | null };
  pos: {
    saleCount: number;
    totalPoisha: number;
    lastSaleAt: string | null;
    recent: { id: string; receiptNo: string; totalPoisha: number; createdAt: string }[];
  };
  canEditNotes: boolean;
}

/* Table v2 remainder: client-side sort (name / orders / success rate /
 * LTV) + saved views (search + sort) + column visibility, persisted
 * per staff user in localStorage (see src/admin/table-prefs.tsx).
 * Every desktop-table column except the customer name can be hidden. */
type CustomerSortKey = "name" | "orders" | "success" | "ltv";
type CustomerSort = { key: CustomerSortKey; dir: "asc" | "desc" };
interface CustomerFiltersState {
  tag: string;
  blocked: string; // "" | "true" | "false"
  hasOrders: string;
  district: string;
  minSpendBdt: string;
  createdFrom: string;
  createdTo: string;
}
const EMPTY_FILTERS: CustomerFiltersState = {
  tag: "",
  blocked: "",
  hasOrders: "",
  district: "",
  minSpendBdt: "",
  createdFrom: "",
  createdTo: "",
};
interface CustomerViewState {
  search: string;
  sort: CustomerSort | null;
  filters?: CustomerFiltersState;
  pageSize?: number;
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
        className={`flex items-center gap-1 transition motion-fast hover:text-primary-strong ${active ? "text-primary-strong" : ""}`}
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
    { key: "risk", label: s.tabRisk },
    { key: "inbox", label: s.tabInbox },
    { key: "calls", label: s.tabCalls },
    { key: "support", label: s.tabSupport },
    { key: "addresses", label: s.tabAddresses },
    { key: "wallet", label: s.tabWallet },
    { key: "referral", label: s.tabReferral },
    { key: "consent", label: s.tabConsent },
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
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<CustomerSort | null>(null);
  /* CRM W2: server pagination + filters + dialogs. */
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [draftFilters, setDraftFilters] = useState<CustomerFiltersState>(EMPTY_FILTERS);
  // Wave L1-C: district filter was blind free text (server matches
  // contains/insensitive, so a wrong spelling just returns nobody).
  // Offer the canonical 64 districts as a datalist; typing a partial
  // name still works.
  const [districtOptions, setDistrictOptions] = useState<{ nameEn: string; nameBn: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/geo")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("geo"))))
      .then((json: { data?: { districts: { nameEn: string; nameBn: string }[] }[] }) => {
        if (cancelled || !Array.isArray(json.data)) return;
        setDistrictOptions(json.data.flatMap((d) => d.districts));
      })
      .catch(() => {
        // Datalist is a hint only; the text filter keeps working.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [filters, setFilters] = useState<CustomerFiltersState>(EMPTY_FILTERS);
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<null | "create" | "edit" | "merge" | "anonymize" | "import">(null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", tags: "", birthDate: "" });
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [formWarning, setFormWarning] = useState("");
  const [anonymizeReason, setAnonymizeReason] = useState("");
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeCandidates, setMergeCandidates] = useState<Customer[]>([]);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [importCsv, setImportCsv] = useState("");
  const [importFileName, setImportFileName] = useState("");
  const [importPreview, setImportPreview] = useState<null | {
    totalRows: number; willCreate: number; willUpdate: number;
    duplicatesInFile: number; invalid: number;
    rows: { row: number; phone: string | null; name: string; action: string; reasons: string[] }[];
  }>(null);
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
  /* CRM W3: note edit + inline points adjust state. */
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const [adjustPoints, setAdjustPoints] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [adjustFeedback, setAdjustFeedback] = useState("");
  /* CRM W7: store-credit adjust state (taka input, poisha on wire). */
  const [creditAmount, setCreditAmount] = useState("");
  const [creditReason, setCreditReason] = useState("");
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditFeedback, setCreditFeedback] = useState("");

  function toggleSort(key: CustomerSortKey) {
    setSort((prev) => {
      if (prev?.key !== key) return { key, dir: key === "name" ? "asc" : "desc" };
      return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
    });
  }

  function applyCustomerView(view: SavedView<CustomerViewState>) {
    const s = view.state;
    setSearch(typeof s?.search === "string" ? s.search : "");
    if (s?.filters) {
      setDraftFilters({ ...EMPTY_FILTERS, ...s.filters });
      setFilters({ ...EMPTY_FILTERS, ...s.filters });
    }
    if (s?.pageSize) setPageSize(s.pageSize);
    setPage(1);
    const savedSort = s?.sort;
    setSort(
      savedSort && (["name", "orders", "success", "ltv"] as string[]).includes(savedSort.key)
        ? { key: savedSort.key, dir: savedSort.dir === "asc" ? "asc" : "desc" }
        : null,
    );
  }

  const buildQuery = useCallback(
    (forExport = false) => {
      const qs = new URLSearchParams();
      if (!forExport) {
        qs.set("page", String(page));
        qs.set("pageSize", String(pageSize));
      }
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());
      if (filters.tag.trim()) qs.set("tag", filters.tag.trim());
      if (filters.blocked) qs.set("blocked", filters.blocked);
      if (filters.hasOrders) qs.set("hasOrders", filters.hasOrders);
      if (filters.district.trim()) qs.set("district", filters.district.trim());
      const minSpend = Number(filters.minSpendBdt);
      if (filters.minSpendBdt.trim() && Number.isFinite(minSpend) && minSpend > 0) {
        qs.set("minSpendPoisha", String(Math.round(minSpend * 100)));
      }
      if (filters.createdFrom) qs.set("createdFrom", filters.createdFrom);
      if (filters.createdTo) qs.set("createdTo", filters.createdTo);
      return qs;
    },
    [page, pageSize, debouncedSearch, filters],
  );

  const load = useCallback(async () => {
    setLoadState("loading");
    try {
      const res = await fetch(`/api/v1/admin/customers?${buildQuery().toString()}`);
      const body = (await res.json().catch(() => null)) as
        | { data?: Customer[]; meta?: { total?: number }; error?: { code: string; message: string } }
        | null;
      if (res.ok && body && "data" in body && body.data) {
        setCustomers(body.data);
        setTotal(body.meta?.total ?? body.data.length);
        setSelectedId((prev) =>
          prev && body.data!.some((c) => c.id === prev) ? prev : body.data![0]?.id ?? null,
        );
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
  }, [buildQuery, s, locale]);

  useEffect(() => {
    // ?search= lands here from the command palette's customer links.
    const initial = new URLSearchParams(window.location.search).get("search") ?? "";
    if (initial) {
      setSearch(initial);
      setDebouncedSearch(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Server search: typing debounces into the API query (the old
   * client-only filter over the first 100 rows is gone). */
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== search) setPage(1);
        return search;
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const filtered = customers;
    if (!sort) return filtered;
    const mul = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sort.key === "name") return a.name.localeCompare(b.name) * mul;
      if (sort.key === "orders") return (a.totalOrders - b.totalOrders) * mul;
      if (sort.key === "success") return ((customerSuccessRate(a) ?? -1) - (customerSuccessRate(b) ?? -1)) * mul;
      return (a.lifetimeValuePoisha - b.lifetimeValuePoisha) * mul;
    });
  }, [customers, sort]);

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
    setEditingNoteId(null);
    setAdjustPoints("");
    setAdjustReason("");
    setAdjustFeedback("");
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

/* CRM W3: note edit/pin/delete (customers.edit server-side; the
   * buttons render only when profile.canEditNotes). */
  async function handleNotePatch(noteId: string, patch: { text?: string; pinned?: boolean }) {
    if (!selectedIdForFetch || noteBusy) return;
    setNoteBusy(true);
    setActionError("");
    try {
      const res = await fetch(`/api/v1/admin/customers/${selectedIdForFetch}/notes`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ noteId, ...patch }),
      });
      const parsed = (await res.json().catch(() => null)) as { data?: { notes?: ProfileNote[] }; error?: { message: string } } | null;
      if (res.ok && parsed?.data?.notes) {
        const notes = parsed.data.notes;
        setProfile((prev) => (prev ? { ...prev, notes } : prev));
        setEditingNoteId(null);
      } else {
        setActionError(apiErrorText(parsed?.error, locale, s.actionFailed));
      }
    } catch {
      setActionError(s.actionFailed);
    }
    setNoteBusy(false);
  }

  async function handleNoteDelete(noteId: string) {
    if (!selectedIdForFetch || noteBusy) return;
    if (!window.confirm(s.noteDeleteConfirm)) return;
    setNoteBusy(true);
    setActionError("");
    try {
      const res = await fetch(
        `/api/v1/admin/customers/${selectedIdForFetch}/notes?noteId=${encodeURIComponent(noteId)}`,
        { method: "DELETE" },
      );
      const parsed = (await res.json().catch(() => null)) as { data?: { notes?: ProfileNote[] }; error?: { message: string } } | null;
      if (res.ok && parsed?.data?.notes) {
        const notes = parsed.data.notes;
        setProfile((prev) => (prev ? { ...prev, notes } : prev));
      } else {
        setActionError(apiErrorText(parsed?.error, locale, s.actionFailed));
      }
    } catch {
      setActionError(s.actionFailed);
    }
    setNoteBusy(false);
  }

  /* CRM W3: inline points adjust reuses the loyalty.manage-gated
   * loyalty API (reason + idempotency + audit live there). */
  async function handleAdjustPoints() {
    if (!selectedIdForFetch || adjustBusy) return;
    const points = Number(adjustPoints);
    if (!Number.isInteger(points) || points === 0 || adjustReason.trim().length < 3) {
      setAdjustFeedback(s.pointsAdjustFailed);
      return;
    }
    setAdjustBusy(true);
    setAdjustFeedback("");
    const res = await postAction(`/api/v1/admin/loyalty`, {
      customerId: selectedIdForFetch,
      points,
      reason: adjustReason.trim(),
      idempotencyKey: `crm-profile-${selectedIdForFetch}-${Date.now()}`,
    });
    setAdjustBusy(false);
    if (res.ok) {
      setAdjustFeedback(s.pointsAdjustDone);
      setAdjustPoints("");
      setAdjustReason("");
      // Refresh the wallet fold from the profile API.
      try {
        const profileRes = await fetch(`/api/v1/admin/customers/${selectedIdForFetch}/profile`);
        const profileBody = (await profileRes.json().catch(() => null)) as { data?: ProfileExtras } | null;
        if (profileRes.ok && profileBody?.data) setProfile(profileBody.data);
      } catch {
        /* balance refresh is best-effort; the adjust itself landed */
      }
    } else {
      setAdjustFeedback(apiErrorText(res.body?.error, locale, s.pointsAdjustFailed));
    }
  }

  /* CRM W7: store-credit grant/deduct via customers.edit route.
   * Taka input -> integer poisha by exact decimal-string math. */
  async function handleAdjustStoreCredit() {
    if (!selectedIdForFetch || creditBusy) return;
    const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(creditAmount.trim());
    if (!match || creditReason.trim().length < 3) {
      setCreditFeedback(s.storeCreditAdjustFailed);
      return;
    }
    const poisha =
      (Number(match[2]) * 100 + (match[3] ? Number(match[3].padEnd(2, "0")) : 0)) *
      (match[1] === "-" ? -1 : 1);
    if (poisha === 0) {
      setCreditFeedback(s.storeCreditAdjustFailed);
      return;
    }
    setCreditBusy(true);
    setCreditFeedback("");
    const res = await postAction(
      `/api/v1/admin/customers/${selectedIdForFetch}/store-credit`,
      { deltaPoisha: poisha, reason: creditReason.trim() },
    );
    setCreditBusy(false);
    if (res.ok) {
      setCreditFeedback(s.storeCreditAdjustDone);
      setCreditAmount("");
      setCreditReason("");
      try {
        const profileRes = await fetch(`/api/v1/admin/customers/${selectedIdForFetch}/profile`);
        const profileBody = (await profileRes.json().catch(() => null)) as { data?: ProfileExtras } | null;
        if (profileRes.ok && profileBody?.data) setProfile(profileBody.data);
      } catch {
        /* balance refresh is best-effort; the adjust itself landed */
      }
    } else {
      setCreditFeedback(apiErrorText(res.body?.error, locale, s.storeCreditAdjustFailed));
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

  /* ---- CRM W2 handlers: create/edit/export/import/merge/anonymize ---- */
  function openCreate() {
    setForm({ name: "", phone: "", email: "", tags: "", birthDate: "" });
    setFormError(""); setFormWarning("");
    setDialog("create");
  }

  async function openEdit() {
    if (!selected) return;
    setForm({
      name: selected.name,
      phone: selected.phone.includes("*") ? "" : selected.phone,
      email: selected.email ?? "",
      tags: selected.tags.join(", "),
      birthDate: "",
    });
    setFormError(""); setFormWarning("");
    setDialog("edit");
    try {
      const res = await fetch(`/api/v1/admin/customers/${selected.id}`);
      const body = (await res.json().catch(() => null)) as {
        data?: { customer?: { birthDate?: string | null } };
      } | null;
      if (res.ok && body?.data?.customer?.birthDate) {
        setForm((prev) => ({ ...prev, birthDate: body.data!.customer!.birthDate ?? "" }));
      }
    } catch {
      // birthDate stays blank; saving without touching it keeps it
      // only when the field is sent — we omit empty birthDate below
      // unless it was loaded, so a failed load cannot erase it.
    }
  }

  async function handleCreateEdit() {
    if (formBusy) return;
    setFormBusy(true);
    setFormError(""); setFormWarning("");
    const tags = form.tags.split(",").map((x) => x.trim()).filter(Boolean);
    try {
      if (dialog === "create") {
        const res = await postAction("/api/v1/admin/customers", {
          name: form.name.trim(),
          phone: form.phone.trim(),
          ...(form.email.trim() ? { email: form.email.trim() } : {}),
          tags,
          ...(form.birthDate ? { birthDate: form.birthDate } : {}),
        });
        if (res.ok) {
          setDialog(null);
          setPage(1);
          await load();
        } else {
          setFormError(apiErrorText(res.body?.error, locale, s.actionFailed));
        }
      } else if (dialog === "edit" && selected) {
        const res = await fetch(`/api/v1/admin/customers/${selected.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: form.name.trim(),
            email: form.email.trim() === "" ? null : form.email.trim(),
            tags,
            ...(form.birthDate ? { birthDate: form.birthDate } : {}),
            ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
          }),
        });
        const body = (await res.json().catch(() => null)) as {
          data?: Record<string, unknown>;
          warning?: string;
          error?: { message: string };
        } | null;
        if (res.ok) {
          if (body?.warning) setNotice(body.warning);
          setDialog(null);
          await load();
        } else {
          setFormError(apiErrorText(body?.error, locale, s.actionFailed));
        }
      }
    } catch {
      setFormError(s.actionFailed);
    }
    setFormBusy(false);
  }

  async function handleExport() {
    setNotice("");
    try {
      const res = await fetch(`/api/v1/admin/customers/export?${buildQuery(true).toString()}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
        setNotice(apiErrorText(body?.error, locale, s.actionFailed));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "customers-export.csv";
      a.click();
      URL.revokeObjectURL(url);
      const rows = res.headers.get("x-export-rows") ?? "";
      const truncated = res.headers.get("x-export-truncated") === "true";
      setNotice(
        interpolate(s.exportDone, { rows }) + (truncated ? ` ${s.exportTruncated}` : ""),
      );
    } catch {
      setNotice(s.networkError);
    }
  }

  async function handleImportPreview() {
    if (!importCsv || formBusy) return;
    setFormBusy(true);
    setFormError("");
    const res = await postAction("/api/v1/admin/customers/import", {
      csv: importCsv,
      mode: "dry-run",
      fileName: importFileName || undefined,
    });
    setFormBusy(false);
    if (res.ok && res.body?.data) {
      setImportPreview(res.body.data as never);
    } else {
      setFormError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function handleImportCommit() {
    if (!importCsv || formBusy) return;
    setFormBusy(true);
    setFormError("");
    const res = await postAction("/api/v1/admin/customers/import", {
      csv: importCsv,
      mode: "commit",
      fileName: importFileName || undefined,
    });
    setFormBusy(false);
    if (res.ok && res.body?.data) {
      const d = res.body.data as { created?: number; updated?: number };
      setNotice(interpolate(s.importDone, { created: d.created ?? 0, updated: d.updated ?? 0 }));
      setDialog(null);
      setImportPreview(null);
      setImportCsv("");
      setPage(1);
      await load();
    } else {
      setFormError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function searchMergeCandidates(q: string) {
    setMergeSearch(q);
    if (q.trim().length < 2) {
      setMergeCandidates([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/v1/admin/customers?search=${encodeURIComponent(q.trim())}&pageSize=10`,
      );
      const body = (await res.json().catch(() => null)) as { data?: Customer[] } | null;
      if (res.ok && body?.data) {
        setMergeCandidates(body.data.filter((c) => c.id !== selectedIdForFetch));
      }
    } catch {
      setMergeCandidates([]);
    }
  }

  async function handleMerge() {
    if (!selectedIdForFetch || !mergeTargetId || formBusy) return;
    setFormBusy(true);
    setFormError("");
    const res = await postAction("/api/v1/admin/customers/merge", {
      sourceId: selectedIdForFetch,
      targetId: mergeTargetId,
    });
    setFormBusy(false);
    if (res.ok) {
      setNotice(s.mergeDone);
      setDialog(null);
      setSelectedId(mergeTargetId);
      setMergeTargetId("");
      setMergeSearch("");
      setMergeCandidates([]);
      await load();
    } else {
      setFormError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  async function handleAnonymize() {
    if (!selectedIdForFetch || anonymizeReason.trim() === "" || formBusy) return;
    setFormBusy(true);
    setFormError("");
    const res = await postAction(`/api/v1/admin/customers/${selectedIdForFetch}/anonymize`, {
      confirm: "ANONYMIZE",
      reason: anonymizeReason.trim(),
    });
    setFormBusy(false);
    if (res.ok) {
      setDialog(null);
      setAnonymizeReason("");
      setSelectedId(null);
      await load();
    } else {
      setFormError(apiErrorText(res.body?.error, locale, s.actionFailed));
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <main>
      <PageHeader
        title={s.title}
        subtitle={interpolate(s.description, { total })}
        actions={
          <span className="flex flex-wrap gap-2">
            <Button onClick={openCreate}>{s.addCustomer}</Button>
            <Button
              variant="outline"
              onClick={() => {
                setFormError("");
                setImportPreview(null);
                setDialog("import");
              }}
            >
              {s.importCustomers}
            </Button>
            <Button variant="outline" onClick={() => void handleExport()}>
              {s.exportCsv}
            </Button>
            <Button variant="outline" onClick={() => void load()}>
              {s.refresh}
            </Button>
          </span>
        }
      />

      {notice && (
        <p role="status" className="mb-4 rounded-xl bg-surface-2 px-4 py-3 text-small">
          {notice}
        </p>
      )}

      <Card className="mb-4">
        <div className="relative max-w-md">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-subtle">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={s.searchPlaceholder2}
            aria-label={s.searchAria}
            className="h-11 w-full rounded-xl border border-border/60 bg-card pl-9 pr-3 text-sm shadow-xs outline-none transition duration-fast ease-smooth focus:border-ring focus:ring-2 focus:ring-ring/30"
          />
        </div>
        {/* CRM W2 server filters */}
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-3 md:grid-cols-4 xl:grid-cols-7">
          <label className="block text-caption text-text-muted">
            {s.filterTag}
            <input
              value={draftFilters.tag}
              onChange={(e) => setDraftFilters({ ...draftFilters, tag: e.target.value })}
              list="customer-tag-options"
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            />
            <datalist id="customer-tag-options">
              {[...new Set(customers.flatMap((c) => c.tags))].sort().map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterBlocked}
            <select
              value={draftFilters.blocked}
              onChange={(e) => setDraftFilters({ ...draftFilters, blocked: e.target.value })}
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            >
              <option value="">{s.filterAll}</option>
              <option value="true">{s.filterBlockedOnly}</option>
              <option value="false">{s.filterActiveOnly}</option>
            </select>
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterHasOrders}
            <select
              value={draftFilters.hasOrders}
              onChange={(e) => setDraftFilters({ ...draftFilters, hasOrders: e.target.value })}
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            >
              <option value="">{s.filterAll}</option>
              <option value="true">{s.filterHasOrdersYes}</option>
              <option value="false">{s.filterHasOrdersNo}</option>
            </select>
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterDistrict}
            <input
              value={draftFilters.district}
              onChange={(e) => setDraftFilters({ ...draftFilters, district: e.target.value })}
              list="customer-district-options"
              placeholder={s.filterDistrictHint}
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            />
            <datalist id="customer-district-options">
              {districtOptions.map((d) => (
                <option key={d.nameEn} value={d.nameEn} label={d.nameBn} />
              ))}
            </datalist>
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterMinSpend}
            <input
              value={draftFilters.minSpendBdt}
              onChange={(e) => setDraftFilters({ ...draftFilters, minSpendBdt: e.target.value.replace(/[^0-9.]/g, "") })}
              inputMode="decimal"
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            />
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterCreatedFrom}
            <input
              type="date"
              value={draftFilters.createdFrom}
              onChange={(e) => setDraftFilters({ ...draftFilters, createdFrom: e.target.value })}
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            />
          </label>
          <label className="block text-caption text-text-muted">
            {s.filterCreatedTo}
            <input
              type="date"
              value={draftFilters.createdTo}
              onChange={(e) => setDraftFilters({ ...draftFilters, createdTo: e.target.value })}
              className="mt-1 h-10 w-full rounded-lg border border-border/60 bg-card px-2.5 text-sm text-text-main outline-none focus:border-ring"
            />
          </label>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              setFilters(draftFilters);
              setPage(1);
            }}
          >
            {s.applyFilters}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setDraftFilters(EMPTY_FILTERS);
              setFilters(EMPTY_FILTERS);
              setSearch("");
              setPage(1);
            }}
          >
            {s.clearFilters}
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 pt-3">
          <SavedViewsBar<CustomerViewState>
            views={customerViews.views}
            ready={customerViews.ready}
            currentState={{ search, sort, filters, pageSize }}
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
          <Button variant="outline" className="mt-4 bg-card" onClick={() => void load()}>
            {s.tryAgain}
          </Button>
        </div>
      )}

      {loadState === "ready" && visible.length === 0 && (() => {
        const hasActiveFilter =
          search.trim() !== "" ||
          Object.values(filters).some((v) => v.trim() !== "");
        return (
          <div role="status">
            <EmptyState
              title={s.emptyTitle}
              description={hasActiveFilter ? s.emptyTextFiltered : s.emptyTextNone}
            >
              {hasActiveFilter ? (
                <Button
                  variant="outline"
                  className="mt-5"
                  onClick={() => {
                    setDraftFilters(EMPTY_FILTERS);
                    setFilters(EMPTY_FILTERS);
                    setSearch("");
                    setPage(1);
                  }}
                >
                  {s.clearFilters}
                </Button>
              ) : (
                <Button className="mt-5" onClick={openCreate}>
                  {s.addCustomer}
                </Button>
              )}
            </EmptyState>
          </div>
        );
      })()}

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
                      <td className="px-4 py-3 font-mono tabular-nums">{customerSuccessRate(c) === null ? s.successNew : `${customerSuccessRate(c)}%`}</td>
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
                aria-current={isSelected || undefined}
                className={`cursor-pointer rounded-2xl border border-border/60 bg-card p-4 shadow-xs transition duration-fast ease-smooth ${isSelected ? "bg-brand-soft ring-1 ring-primary/30" : ""}`}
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
                    <span className="font-mono font-semibold tabular-nums">{customerSuccessRate(c) === null ? s.successNew : `${customerSuccessRate(c)}%`}</span>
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

      {loadState === "ready" && total > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {s.prevPage}
          </Button>
          <span className="text-small text-text-muted">
            {interpolate(s.pageInfo, { page, pages: totalPages, total })}
          </span>
          <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
            {s.nextPage}
          </Button>
          <label className="ml-auto flex items-center gap-2 text-small text-text-muted">
            {s.perPage}
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-10 rounded-lg border border-border/60 bg-card px-2 text-sm outline-none focus:border-ring"
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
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
              <Button variant="outline" size="sm" onClick={() => void openEdit()}>
                {s.quickEdit}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFormError("");
                  setMergeTargetId("");
                  setMergeSearch("");
                  setMergeCandidates([]);
                  setDialog("merge");
                }}
              >
                {s.quickMerge}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFormError("");
                  setAnonymizeReason("");
                  setDialog("anonymize");
                }}
              >
                {s.quickAnonymize}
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
                  className="mt-2 w-full rounded-lg border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30"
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
                  className="h-10 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30"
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
                className="h-9 w-40 rounded-lg border border-border/60 bg-card px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30"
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
                  className={`min-h-[44px] rounded-full px-3 py-1.5 text-caption font-medium transition ${
                    activeTab === tab.key
                      ? "bg-primary-strong text-white"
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
                        <Link href={`/admin/orders/${o.id}`} className="font-mono font-medium text-primary-strong hover:underline">{o.orderNo}</Link>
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

            {/* CRM W3 wallet: points gated on module.loyalty, store
                credit always visible, adjust only with loyalty.manage. */}
            {activeTab === "wallet" && profileState === "ready" && profile && (
              <div className="mt-4">
                <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                  <p className="text-caption font-medium text-text-muted">{s.storeCreditLabel}</p>
                  <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">{formatBdt(profile.wallet.storeCreditBalancePoisha)}</p>
                  <p className="mt-0.5 text-caption text-text-subtle">{s.storeCreditNote}</p>
                </div>
                {profile.wallet.canAdjustStoreCredit && (
                  <div className="mt-3 rounded-xl bg-surface-2 p-3.5">
                    <p className="text-small font-medium">{s.storeCreditAdjustTitle}</p>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <label className="block text-caption text-text-muted">
                        {s.storeCreditAdjustAmount}
                        <input
                          value={creditAmount}
                          onChange={(e) => setCreditAmount(e.target.value)}
                          inputMode="decimal"
                          placeholder="+100 / -50"
                          className="mt-1 block h-11 w-32 rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                        />
                      </label>
                      <label className="block min-w-48 flex-1 text-caption text-text-muted">
                        {s.storeCreditAdjustReason}
                        <input
                          value={creditReason}
                          onChange={(e) => setCreditReason(e.target.value)}
                          maxLength={500}
                          className="mt-1 block h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                        />
                      </label>
                      <Button size="sm" onClick={() => void handleAdjustStoreCredit()} disabled={creditBusy || creditAmount.trim() === "" || creditReason.trim().length < 3}>
                        {creditBusy ? s.working : s.storeCreditAdjustSubmit}
                      </Button>
                    </div>
                    {creditFeedback && <p className="mt-2 text-caption text-text-muted">{creditFeedback}</p>}
                  </div>
                )}
                <p className="mt-3 text-small font-medium">{s.storeCreditHistory}</p>
                {profile.wallet.storeCreditEntries.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.storeCreditHistoryEmpty}</p>
                ) : (
                  <ul className="mt-1 divide-y divide-border/60">
                    {profile.wallet.storeCreditEntries.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <span className="font-mono tabular-nums">{e.deltaPoisha > 0 ? "+" : ""}{formatBdt(e.deltaPoisha)}</span>
                        <span className="text-text-muted">{e.reason}</span>
                        <span className="text-text-subtle">{e.createdAt.slice(0, 10)}</span>
                        <span className="ml-auto font-mono tabular-nums text-text-muted">{formatBdt(e.balanceAfterPoisha)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!profile.wallet.loyaltyEnabled ? (
                  <p className="mt-3 text-small text-text-muted">{s.walletLoyaltyOff}</p>
                ) : (
                  <>
                    <div className="mt-3 grid grid-cols-3 gap-3">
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
                    {profile.wallet.canAdjustPoints && (
                      <div className="mt-3 rounded-xl bg-surface-2 p-3.5">
                        <p className="text-small font-medium">{s.pointsAdjustTitle}</p>
                        <div className="mt-2 flex flex-wrap items-end gap-2">
                          <label className="block text-caption text-text-muted">
                            {s.pointsAdjustAmount}
                            <input
                              value={adjustPoints}
                              onChange={(e) => setAdjustPoints(e.target.value)}
                              inputMode="numeric"
                              placeholder="+100 / -50"
                              className="mt-1 block h-11 w-32 rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                            />
                          </label>
                          <label className="block min-w-48 flex-1 text-caption text-text-muted">
                            {s.pointsAdjustReason}
                            <input
                              value={adjustReason}
                              onChange={(e) => setAdjustReason(e.target.value)}
                              maxLength={500}
                              className="mt-1 block h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                            />
                          </label>
                          <Button size="sm" onClick={() => void handleAdjustPoints()} disabled={adjustBusy || adjustPoints.trim() === "" || adjustReason.trim().length < 3}>
                            {adjustBusy ? s.working : s.pointsAdjustSubmit}
                          </Button>
                        </div>
                        {adjustFeedback && <p className="mt-2 text-caption text-text-muted">{adjustFeedback}</p>}
                      </div>
                    )}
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
                  </>
                )}
              </div>
            )}

            {/* CRM W3 notes: CustomerNote table, pinned first. */}
            {activeTab === "notes" && profileState === "ready" && profile && (
              <div className="mt-4">
                <textarea
                  ref={noteInputRef}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder={s.notePlaceholder}
                  rows={3}
                  maxLength={2000}
                  className="w-full rounded-lg border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30"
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
                        {editingNoteId === n.id ? (
                          <>
                            <textarea
                              value={editingNoteText}
                              onChange={(e) => setEditingNoteText(e.target.value)}
                              rows={3}
                              maxLength={2000}
                              className="w-full rounded-lg border border-border/60 bg-card px-3 py-2 text-sm outline-none focus:border-ring"
                            />
                            <span className="mt-2 flex gap-2">
                              <Button size="sm" onClick={() => void handleNotePatch(n.id, { text: editingNoteText.trim() })} disabled={noteBusy || editingNoteText.trim() === ""}>{s.noteSave}</Button>
                              <Button size="sm" variant="outline" onClick={() => setEditingNoteId(null)}>{s.cancel}</Button>
                            </span>
                          </>
                        ) : (
                          <>
                            <p className="flex flex-wrap items-start gap-2">
                              <span className="min-w-0 flex-1">{n.text}</span>
                              {n.pinned && <Badge tone="brand">{s.notePinnedBadge}</Badge>}
                            </p>
                            <p className="mt-1 text-caption text-text-subtle">{n.authorName} — {n.createdAt.slice(0, 16).replace("T", " ")}</p>
                            {profile.canEditNotes && (
                              <span className="mt-1.5 flex flex-wrap gap-1.5">
                                <Button size="sm" variant="outline" disabled={noteBusy} onClick={() => void handleNotePatch(n.id, { pinned: !n.pinned })}>
                                  {n.pinned ? s.noteUnpin : s.notePin}
                                </Button>
                                <Button size="sm" variant="outline" disabled={noteBusy} onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.text); }}>
                                  {s.noteEdit}
                                </Button>
                                <Button size="sm" variant="outline" disabled={noteBusy} onClick={() => void handleNoteDelete(n.id)}>
                                  {s.noteDelete}
                                </Button>
                              </span>
                            )}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 risk tab — stored assessment + real counts only. */}
            {activeTab === "risk" && profileState === "ready" && profile && (
              <div className="mt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-small font-medium text-text-muted">{s.riskLevelLabel}:</span>
                  <Badge tone={profile.risk.level === "High" ? "danger" : profile.risk.level === "Medium" ? "warning" : profile.risk.level === "Low" ? "success" : "neutral"}>
                    {profile.risk.level === "High" ? s.riskHigh : profile.risk.level === "Medium" ? s.riskMedium : profile.risk.level === "Low" ? s.riskLow : s.riskUnknown}
                  </Badge>
                  <span className="text-caption text-text-subtle">
                    {profile.risk.levelSource === "customer_blocked" ? s.riskSourceBlocked
                      : profile.risk.levelSource === "blacklist" ? s.riskSourceBlacklist
                      : profile.risk.levelSource === "latest_assessment" ? s.riskSourceAssessment
                      : profile.risk.levelSource === "order_history" ? s.riskSourceHistory
                      : s.riskSourceNone}
                  </span>
                </div>
                {profile.risk.blocked && profile.risk.blacklistReason && (
                  <p className="mt-2 text-small text-danger">{interpolate(s.riskBlockedReason, { reason: profile.risk.blacklistReason })}</p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.riskSuccessRate}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">
                      {profile.risk.successRatePercent === null ? s.successNew : `${profile.risk.successRatePercent}%`}
                    </p>
                    <p className="mt-0.5 text-caption text-text-subtle">
                      {interpolate(s.riskOrdersSummary, { total: profile.risk.totalOrders, delivered: profile.risk.deliveredOrders, cancelled: profile.risk.cancelledOrders, returned: profile.risk.returnedOrders })}
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.riskCodReturn}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">
                      {profile.risk.codReturnRatePercent === null ? s.riskNoHistory : `${profile.risk.codReturnRatePercent}%`}
                    </p>
                    <p className="mt-0.5 text-caption text-text-subtle">
                      {interpolate(s.riskCodSummary, { completed: profile.risk.codCompletedOrders, returned: profile.risk.codReturnedOrders })}
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-small text-text-muted">
                  {profile.risk.latestAssessment
                    ? interpolate(s.riskLatestAssessment, { orderNo: profile.risk.latestAssessment.orderNo, score: profile.risk.latestAssessment.score, action: profile.risk.latestAssessment.action })
                    : s.riskNoAssessment}
                </p>
                {profile.risk.latestAssessment && profile.risk.latestAssessment.reasons.length > 0 && (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {profile.risk.latestAssessment.reasons.map((r) => (
                      <li key={r.signal}><Badge tone={r.points > 0 ? "warning" : "success"}>{locale === "bn" ? r.labelBn : r.labelEn} ({r.points > 0 ? `+${r.points}` : r.points})</Badge></li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-caption text-text-subtle">
                  {interpolate(s.riskDuplicateSignals, { count: profile.risk.duplicateSignals.count, assessed: profile.risk.duplicateSignals.assessedOrders })}
                </p>
                <p className="mt-4 text-small font-medium">{s.riskFraudListTitle}</p>
                {profile.risk.fraudListEntries.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.riskFraudListEmpty}</p>
                ) : (
                  <ul className="mt-1.5 space-y-1.5">
                    {profile.risk.fraudListEntries.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
                        <Badge tone={e.listType === "blacklist" ? "danger" : "success"}>{e.listType}</Badge>
                        <span className="text-text-muted">
                          {e.source === "customer_block" ? s.riskEntrySourceCustomerBlock : e.source === "automation" ? s.riskEntrySourceAutomation : s.riskEntrySourceManual}
                        </span>
                        {e.reason && <span>{e.reason}</span>}
                        <span className="text-text-subtle">{e.createdAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-4 text-small font-medium">{s.riskFlaggedTitle}</p>
                {profile.risk.flaggedOrders.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.riskFlaggedEmpty}</p>
                ) : (
                  <ul className="mt-1.5 divide-y divide-border/60">
                    {profile.risk.flaggedOrders.map((o) => (
                      <li key={o.id} className="py-2 text-small">
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Link href={`/admin/orders/${o.id}`} className="font-mono font-medium text-primary-strong hover:underline">{o.orderNo}</Link>
                          <Badge tone="neutral">{o.status}</Badge>
                          <span className="font-mono tabular-nums">{interpolate(s.riskScoreLabel, { score: o.riskScore })}</span>
                          <span className="font-mono tabular-nums">{formatBdt(o.totalPoisha)}</span>
                          <span className="text-text-subtle">{o.createdAt.slice(0, 10)}</span>
                        </span>
                        {o.fraud ? (
                          o.fraud.reasons.length > 0 ? (
                            <span className="mt-1 flex flex-wrap gap-1.5">
                              {o.fraud.reasons.map((r) => (
                                <Badge key={r.signal} tone={r.points > 0 ? "warning" : "success"}>{locale === "bn" ? r.labelBn : r.labelEn} ({r.points > 0 ? `+${r.points}` : r.points})</Badge>
                              ))}
                            </span>
                          ) : null
                        ) : (
                          <span className="mt-1 block text-caption text-text-subtle">{s.riskReasonsNotStored}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 inbox tab. */}
            {activeTab === "inbox" && profileState === "ready" && profile && (
              <div className="mt-4">
                <Link href="/admin/inbox" className="text-small font-medium text-primary-strong hover:underline">{s.inboxOpen}</Link>
                {profile.inbox.length === 0 ? (
                  <p className="mt-2 text-small text-text-muted">{s.inboxEmpty}</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border/60">
                    {profile.inbox.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <Badge tone="info">{c.channel}</Badge>
                        <span>{c.customerName ?? "—"}</span>
                        <Badge tone="neutral">{c.status}</Badge>
                        {c.matchedBy === "phone" && <Badge tone="warning">{s.matchedByPhone}</Badge>}
                        <span className="text-text-subtle">{c.lastMessageAt.slice(0, 16).replace("T", " ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 call-history tab. */}
            {activeTab === "calls" && profileState === "ready" && profile && (
              <div className="mt-4">
                <Link href="/admin/call-center" className="text-small font-medium text-primary-strong hover:underline">{s.callsOpen}</Link>
                {profile.callTasks.length === 0 ? (
                  <p className="mt-2 text-small text-text-muted">{s.callsEmpty}</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border/60">
                    {profile.callTasks.map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <Badge tone="neutral">{t.kind}</Badge>
                        <Badge tone="info">{t.status}</Badge>
                        <span className="text-text-muted">{interpolate(s.callAttempts, { count: t.attempts })}</span>
                        {t.matchedBy === "phone" && <Badge tone="warning">{s.matchedByPhone}</Badge>}
                        {t.note && <span className="text-text-muted">{t.note}</span>}
                        <span className="text-text-subtle">{t.createdAt.slice(0, 16).replace("T", " ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 tickets + reviews + cross-links tab. */}
            {activeTab === "support" && profileState === "ready" && profile && (
              <div className="mt-4">
                <p className="flex flex-wrap items-center gap-3 text-small font-medium">
                  {s.ticketsTitle}
                  <Link href="/admin/tickets" className="font-medium text-primary-strong hover:underline">{s.ticketsOpen}</Link>
                </p>
                {profile.tickets.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.ticketsEmpty}</p>
                ) : (
                  <ul className="mt-1.5 divide-y divide-border/60">
                    {profile.tickets.map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <span>{t.subject}</span>
                        <Badge tone="neutral">{t.status}</Badge>
                        <span className="text-text-subtle">{t.updatedAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-4 flex flex-wrap items-center gap-3 text-small font-medium">
                  {s.reviewsTitle}
                  <Link href="/admin/reviews" className="font-medium text-primary-strong hover:underline">{s.reviewsOpen}</Link>
                </p>
                {profile.reviews.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.reviewsEmpty}</p>
                ) : (
                  <ul className="mt-1.5 divide-y divide-border/60">
                    {profile.reviews.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <span className="font-mono tabular-nums">{r.rating}/5</span>
                        <span>{(locale === "bn" ? r.productNameBn : r.productNameEn) ?? r.title ?? "—"}</span>
                        <Badge tone="neutral">{r.status}</Badge>
                        <span className="text-text-subtle">{r.createdAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-4 text-small font-medium">{s.crossLinksTitle}</p>
                {profile.crossLinks.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.crossLinksEmpty}</p>
                ) : (
                  <ul className="mt-1.5 flex flex-wrap gap-2">
                    {profile.crossLinks.map((c) => (
                      <li key={`${c.kind}-${c.id}`}>
                        <Link href={c.href} className="inline-flex min-h-[44px] flex-wrap items-center gap-1.5 rounded-xl border border-border/60 px-3 py-1.5 text-small hover:bg-surface-2">
                          <Badge tone="brand">{c.kind === "b2b" ? s.crossB2b : c.kind === "reseller" ? s.crossReseller : c.kind === "vendor" ? s.crossVendor : s.crossAffiliate}</Badge>
                          <span>{c.name}</span>
                          <Badge tone="neutral">{c.status}</Badge>
                          <span className="text-caption text-text-subtle">{c.matchedBy === "phone" ? s.matchedByPhone : s.matchedByEmail}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 referral tab. */}
            {activeTab === "referral" && profileState === "ready" && profile && (
              <div className="mt-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.referralCodeLabel}</p>
                    <p className="mt-0.5 break-all font-mono text-small font-bold">{profile.referral.referralCode ?? s.referralCodeNone}</p>
                  </div>
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.referralEarned}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">{profile.referral.earnedRewardPoints}</p>
                  </div>
                  <div className="rounded-xl bg-surface-2 px-3.5 py-3">
                    <p className="text-caption font-medium text-text-muted">{s.referralPending}</p>
                    <p className="mt-0.5 font-mono text-h3 font-bold tabular-nums">{profile.referral.pendingCount}</p>
                  </div>
                </div>
                <p className="mt-4 text-small font-medium">{s.referralListTitle}</p>
                {profile.referral.referred.length === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.referralEmpty}</p>
                ) : (
                  <ul className="mt-1.5 divide-y divide-border/60">
                    {profile.referral.referred.map((r) => (
                      <li key={r.customerId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                        <span>{r.name}</span>
                        <span className="font-mono tabular-nums text-text-muted">{r.phoneMasked}</span>
                        <Badge tone="neutral">{r.status}</Badge>
                        <span className="text-text-muted">{interpolate(s.referralReward, { points: r.referrerRewardPoints })}</span>
                        <span className="text-text-subtle">{r.createdAt.slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CRM W3 consent + POS tab. */}
            {activeTab === "consent" && profileState === "ready" && profile && (
              <div className="mt-4">
                <p className="flex flex-wrap items-center gap-3 text-small font-medium">
                  {s.consentTitle}
                  <Link href="/admin/customers/segments" className="font-medium text-primary-strong hover:underline">{s.consentSegmentsLink}</Link>
                </p>
                <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {([
                    [s.consentSms, profile.consent.sms],
                    [s.consentEmail, profile.consent.email],
                    [s.consentWhatsapp, profile.consent.whatsapp],
                    [s.consentPush, profile.consent.push],
                  ] as const).map(([label, on]) => (
                    <li key={label} className="rounded-xl bg-surface-2 px-3.5 py-3">
                      <p className="text-caption font-medium text-text-muted">{label}</p>
                      <p className="mt-1"><Badge tone={on ? "success" : "neutral"}>{on ? s.consentOn : s.consentOff}</Badge></p>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-caption text-text-subtle">
                  {profile.consent.updatedAt
                    ? interpolate(s.consentMeta, { source: profile.consent.source ?? "—", at: profile.consent.updatedAt.slice(0, 16).replace("T", " ") })
                    : s.consentMetaNone}
                </p>
                <p className="mt-4 text-small font-medium">{s.posTitle}</p>
                {profile.pos.saleCount === 0 ? (
                  <p className="mt-1 text-small text-text-muted">{s.posEmpty}</p>
                ) : (
                  <>
                    <p className="mt-1 text-small text-text-muted">
                      {interpolate(s.posSummary, { count: profile.pos.saleCount, total: formatBdt(profile.pos.totalPoisha), last: profile.pos.lastSaleAt?.slice(0, 10) ?? "—" })}
                    </p>
                    <ul className="mt-1.5 divide-y divide-border/60">
                      {profile.pos.recent.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-small">
                          <span className="font-mono">{p.receiptNo}</span>
                          <span className="font-mono tabular-nums">{formatBdt(p.totalPoisha)}</span>
                          <span className="text-text-subtle">{p.createdAt.slice(0, 10)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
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
                          <Link href={`/admin/orders/${item.orderId}`} className="text-primary-strong hover:underline">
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
      {/* CRM W2 dialogs */}
      {dialog && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-card p-5 shadow-xl">
            {(dialog === "create" || dialog === "edit") && (
              <>
                <h2 className="font-display text-h3 font-semibold">
                  {dialog === "create" ? s.createTitle : s.editTitle}
                </h2>
                <div className="mt-4 space-y-3">
                  <label className="block text-small">
                    {s.fieldName}
                    <input
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      maxLength={120}
                      className="mt-1 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                    />
                  </label>
                  <label className="block text-small">
                    {s.fieldPhone}
                    <input
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      placeholder={dialog === "edit" && selected ? displayPhone(selected.phone, false) : "01XXXXXXXXX"}
                      inputMode="tel"
                      className="mt-1 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                    />
                  </label>
                  {dialog === "edit" && form.phone.trim() !== "" && (
                    <p className="text-caption text-text-muted">{s.phoneChangeWarning}</p>
                  )}
                  <label className="block text-small">
                    {s.fieldEmail}
                    <input
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      type="email"
                      className="mt-1 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                    />
                  </label>
                  <label className="block text-small">
                    {s.fieldTags}
                    <input
                      value={form.tags}
                      onChange={(e) => setForm({ ...form, tags: e.target.value })}
                      className="mt-1 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                    />
                  </label>
                  <label className="block text-small">
                    {s.fieldBirthDate}
                    <input
                      type="date"
                      value={form.birthDate}
                      onChange={(e) => setForm({ ...form, birthDate: e.target.value })}
                      className="mt-1 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                    />
                  </label>
                </div>
                {formWarning && <p className="mt-3 text-small text-text-muted">{formWarning}</p>}
                {formError && (
                  <p role="alert" className="mt-3 text-small text-danger">
                    {formError}
                  </p>
                )}
                <div className="mt-5 flex gap-2">
                  <Button
                    onClick={() => void handleCreateEdit()}
                    disabled={formBusy || form.name.trim() === "" || (dialog === "create" && form.phone.trim() === "")}
                  >
                    {formBusy ? s.saving : dialog === "create" ? s.createSave : s.editSave}
                  </Button>
                  <Button variant="outline" onClick={() => setDialog(null)}>
                    {s.cancel}
                  </Button>
                </div>
              </>
            )}

            {dialog === "merge" && selected && (
              <>
                <h2 className="font-display text-h3 font-semibold">{s.mergeTitle}</h2>
                <p className="mt-2 text-small text-text-muted">
                  {selected.name} — {s.mergeIntro}
                </p>
                <input
                  value={mergeSearch}
                  onChange={(e) => void searchMergeCandidates(e.target.value)}
                  placeholder={s.mergeSearchPlaceholder}
                  className="mt-3 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                />
                <ul className="mt-2 divide-y divide-border/60">
                  {mergeCandidates.map((c) => (
                    <li key={c.id}>
                      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 py-2 text-small">
                        <input
                          type="radio"
                          name="merge-target"
                          checked={mergeTargetId === c.id}
                          onChange={() => setMergeTargetId(c.id)}
                        />
                        <span className="font-medium">{c.name}</span>
                        <span className="font-mono text-text-muted">{displayPhone(c.phone, false)}</span>
                        <span className="text-text-subtle">
                          {c.totalOrders} {s.colOrders}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                {formError && (
                  <p role="alert" className="mt-3 text-small text-danger">
                    {formError}
                  </p>
                )}
                <div className="mt-5 flex gap-2">
                  <Button variant="destructive" onClick={() => void handleMerge()} disabled={formBusy || !mergeTargetId}>
                    {formBusy ? s.working : s.mergeConfirm}
                  </Button>
                  <Button variant="outline" onClick={() => setDialog(null)}>
                    {s.cancel}
                  </Button>
                </div>
              </>
            )}

            {dialog === "anonymize" && selected && (
              <>
                <h2 className="font-display text-h3 font-semibold">{s.anonymizeTitle}</h2>
                <p className="mt-2 text-small text-text-muted">
                  {selected.name} — {s.anonymizeIntro}
                </p>
                <input
                  value={anonymizeReason}
                  onChange={(e) => setAnonymizeReason(e.target.value)}
                  placeholder={s.anonymizeReason}
                  maxLength={500}
                  className="mt-3 h-11 w-full rounded-lg border border-border/60 bg-card px-3 text-sm outline-none focus:border-ring"
                />
                {formError && (
                  <p role="alert" className="mt-3 text-small text-danger">
                    {formError}
                  </p>
                )}
                <div className="mt-5 flex gap-2">
                  <Button
                    variant="destructive"
                    onClick={() => void handleAnonymize()}
                    disabled={formBusy || anonymizeReason.trim() === ""}
                  >
                    {formBusy ? s.working : s.anonymizeConfirm}
                  </Button>
                  <Button variant="outline" onClick={() => setDialog(null)}>
                    {s.cancel}
                  </Button>
                </div>
              </>
            )}

            {dialog === "import" && (
              <>
                <h2 className="font-display text-h3 font-semibold">{s.importTitle}</h2>
                <p className="mt-2 text-small text-text-muted">{s.importIntro}</p>
                <label className="mt-3 block text-small">
                  {s.importPickFile}
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="mt-1 block w-full text-sm"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setImportFileName(file.name);
                      setImportPreview(null);
                      void file.text().then(setImportCsv);
                    }}
                  />
                </label>
                {importFileName && <p className="mt-1 text-caption text-text-muted">{importFileName}</p>}
                {importPreview && (
                  <div className="mt-3">
                    <p className="text-small font-medium">
                      {interpolate(s.importSummary, {
                        total: importPreview.totalRows,
                        create: importPreview.willCreate,
                        update: importPreview.willUpdate,
                        dup: importPreview.duplicatesInFile,
                        invalid: importPreview.invalid,
                      })}
                    </p>
                    <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-border/60">
                      <table className="w-full text-left text-caption">
                        <thead>
                          <tr className="bg-surface-2">
                            <th className="px-2 py-1.5">{s.importRow}</th>
                            <th className="px-2 py-1.5">{s.fieldName}</th>
                            <th className="px-2 py-1.5">{s.importAction}</th>
                            <th className="px-2 py-1.5">{s.importReasons}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importPreview.rows.map((r) => (
                            <tr key={r.row} className="border-t border-border/60">
                              <td className="px-2 py-1.5">{r.row}</td>
                              <td className="px-2 py-1.5">{r.name}</td>
                              <td className="px-2 py-1.5">
                                {r.action === "create"
                                  ? s.actionCreate
                                  : r.action === "update"
                                    ? s.actionUpdate
                                    : r.action === "duplicate"
                                      ? s.actionDuplicate
                                      : s.actionInvalid}
                              </td>
                              <td className="px-2 py-1.5">{r.reasons.join("; ")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                {formError && (
                  <p role="alert" className="mt-3 text-small text-danger">
                    {formError}
                  </p>
                )}
                <div className="mt-5 flex flex-wrap gap-2">
                  {!importPreview ? (
                    <Button onClick={() => void handleImportPreview()} disabled={formBusy || !importCsv}>
                      {formBusy ? s.importPreviewing : s.importPreview}
                    </Button>
                  ) : (
                    <Button onClick={() => void handleImportCommit()} disabled={formBusy}>
                      {formBusy ? s.importCommitting : s.importCommit}
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setDialog(null)}>
                    {s.cancel}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

    </main>
  );
}
