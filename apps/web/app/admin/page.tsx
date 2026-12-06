// Admin dashboard home.
// All figures are real DB aggregations (src/reports/dashboard.ts):
// sales from order-item rows via the reports service, order counts by
// status, low stock from InventoryItem state, pending manual-Trx
// reviews from ManualTrxSubmission. An empty database renders honest
// zeros and empty states — no demo data anywhere on this page.
//
// Presentation (Design Refresh R3, Direction A): bento grid — KPI cards
// with real period strips (আজ / সপ্তাহ / ৩০ দিন), a revenue panel with
// gradient period bars, an orders-by-status donut from countsByStatus,
// pending-actions and low-stock lists, recent orders. Every number
// below comes from the same getDashboardData() call as before; charts
// visualize only those aggregates (no invented time series).
//
// Daily series (backlog #10): DashboardData.dailySeries now carries
// REAL per-day revenue/orders bucketed from the same rows + status
// filter as the totals, so the revenue panel renders a true area chart
// and the KPI cards carry true daily sparklines — still no invented
// trend anywhere. The আজ/সপ্তাহ figures live in the KPI period strips.
//
// Doc 31 D4 (Aurora Pro): the charts now come from the v4 chart kit
// (AreaChart + Sparkline over the same dailySeries), the KPI tiles use
// the StatCard visual language, and accents ride soft/solid tokens.
// The status donut stays bespoke: it needs per-status semantic colours
// and StatusBadge legend rows, which the kit DonutChart (5-colour
// cycle, string labels) cannot carry.
import type { ReactNode } from "react";
import Link from "next/link";
import { Phone } from "@/components/ui/phone";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Money, formatPoisha } from "@/components/ui/money";
import { StatusBadge, type OrderStatus as BadgeOrderStatus } from "@/components/ui/status-badge";
import { UI_STRINGS } from "@/components/ui/strings";
import { AreaChart, Sparkline } from "@/components/ui/chart-kit";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, intlLocale, pick, type Locale } from "@/i18n/locale";
import { ADMIN_STRINGS, type AdminStrings } from "@/admin/strings";
import { getDashboardData } from "@/reports/dashboard";
import { cookies } from "next/headers";
import { featureFlags } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { validateSessionToken } from "@/lib/auth";
import { AttendanceCard } from "@/team/attendance-card";
import type { OrderStatus } from "@/orders/types";

export const dynamic = "force-dynamic";

const BADGE_STATUSES: readonly BadgeOrderStatus[] = [
  "PENDING", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED",
  "DELIVERED", "CANCELLED", "FAILED", "RETURNED", "REFUNDED",
];

/* Inline SVG icons (Lucide-style strokes; lucide-react is not installed). */
const ICON_PATHS: Record<string, ReactNode> = {
  LayoutDashboard: (<><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></>),
  ShoppingCart: (<><circle cx="8" cy="21" r="1" /><circle cx="19" cy="21" r="1" /><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12" /></>),
  CreditCard: (<><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>),
  Truck: (<><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" /><path d="M15 18h-5" /><path d="M15 8h4l3 5v4a1 1 0 0 1-1 1h-2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>),
  PhoneCall: (<><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" /><path d="M15 3a6 6 0 0 1 6 6" /><path d="M15 7a2 2 0 0 1 2 2" /></>),
  Bike: (<><circle cx="18.5" cy="17.5" r="3.5" /><circle cx="5.5" cy="17.5" r="3.5" /><circle cx="15" cy="5" r="1" /><path d="M12 17.5V14l-3-3 4-3 2 3h2" /></>),
  Store: (<><path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7" /><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><path d="M2 7h20v5H2z" /><path d="M9 22v-6h6v6" /></>),
  Inbox: (<><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></>),
  MapPin: (<><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></>),
  Split: (<><path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="m21 3-7.536 7.536a2 2 0 0 1-1.414.584H9" /><path d="m3 3 7.536 7.536A2 2 0 0 0 11.95 11.12H15" /><path d="M12 12v9" /></>),
  Package: (<><path d="m7.5 4.27 9 5.15" /><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>),
  Warehouse: (<><path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z" /><path d="M6 18h12" /><path d="M6 14h12" /><path d="M10 22v-4h4v4" /></>),
  FileText: (<><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /><path d="M10 9H8" /><path d="M16 13H8" /><path d="M16 17H8" /></>),
  Users: (<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>),
  Megaphone: (<><path d="m3 11 18-5v12L3 14v-3z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></>),
  Rocket: (<><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" /><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" /><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" /><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /></>),
  Gift: (<><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M12 8v13" /><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" /><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5" /></>),
  Sparkles: (<><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" /></>),
  BarChart3: (<><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></>),
  LineChart: (<><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /></>),
  TrendingUp: (<><polyline points="22 7 13.5 15.5 8.5 10.5 2 17" /><polyline points="16 7 22 7 22 13" /></>),
  Workflow: (<><rect x="3" y="3" width="6" height="6" rx="1" /><rect x="15" y="15" width="6" height="6" rx="1" /><path d="M9 6h6a3 3 0 0 1 3 3v6" /><circle cx="6" cy="18" r="3" /></>),
  ShieldAlert: (<><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="M12 8v4" /><path d="M12 16h.01" /></>),
  Blocks: (<><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /></>),
  Calculator: (<><rect x="4" y="2" width="16" height="20" rx="2" /><line x1="8" x2="16" y1="6" y2="6" /><line x1="16" x2="16" y1="14" y2="18" /><path d="M16 10h.01" /><path d="M12 10h.01" /><path d="M8 10h.01" /><path d="M12 14h.01" /><path d="M8 14h.01" /><path d="M12 18h.01" /><path d="M8 18h.01" /></>),
  Building2: (<><path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" /><path d="M2 22h20" /><path d="M9 6h1" /><path d="M14 6h1" /><path d="M9 10h1" /><path d="M14 10h1" /><path d="M9 14h1" /><path d="M14 14h1" /><path d="M10 22v-3h4v3" /></>),
  Briefcase: (<><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /></>),
  Settings: (<><circle cx="12" cy="12" r="3" /><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83" /></>),
  Bell: (<><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>),
  Flag: (<><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" x2="4" y1="22" y2="15" /></>),
  ListOrdered: (<><line x1="10" x2="21" y1="6" y2="6" /><line x1="10" x2="21" y1="12" y2="12" /><line x1="10" x2="21" y1="18" y2="18" /><path d="M4 6h1v4" /><path d="M4 10h2" /><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" /></>),
  Palette: (<><circle cx="13.5" cy="6.5" r=".5" /><circle cx="17.5" cy="10.5" r=".5" /><circle cx="8.5" cy="7.5" r=".5" /><circle cx="6.5" cy="12.5" r=".5" /><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.685 1.685 0 0 1 1.69-1.688H21c.928 0 1.664-.75 1.664-1.686C22.664 6.5 17.5 2 12 2z" /></>),
  Plug: (<><path d="M12 22v-5" /><path d="M9 8V2" /><path d="M15 8V2" /><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" /></>),
  ScrollText: (<><path d="M15 2h-8a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /><path d="M9 13h6" /><path d="M9 17h6" /></>),
  Lock: (<><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>),
  Clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  Banknote: (<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>),
  TriangleAlert: (<><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></>),
  ClipboardCheck: (<><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="m9 14 2 2 4-4" /></>),
  ChevronRight: (<><path d="m9 18 6-6-6-6" /></>),
};

function Icon({ name, className = "h-5 w-5" }: { name: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {ICON_PATHS[name] ?? <circle cx="12" cy="12" r="3" />}
    </svg>
  );
}

function greeting(s: AdminStrings, locale: Locale): string {
  // Doc 35 wave 3: the hour is read through the ACTIVE locale helper
  // (intlLocale) instead of a hardcoded "en-GB". The `-u-nu-latn`
  // extension forces Latin digits so the Number() parse below works
  // in Bangla too (bn-BD would render Bengali digits and parse NaN).
  const hour = Number(
    new Intl.DateTimeFormat(`${intlLocale(locale)}-u-nu-latn`, { hour: "numeric", hour12: false, timeZone: "Asia/Dhaka" }).format(new Date()),
  );
  if (hour < 5) return s.greetNight;
  if (hour < 12) return s.greetMorning;
  if (hour < 16) return s.greetNoon;
  if (hour < 19) return s.greetAfternoon;
  return s.greetEvening;
}

function statusCell(status: OrderStatus) {
  if ((BADGE_STATUSES as readonly string[]).includes(status)) {
    return <StatusBadge status={status as BadgeOrderStatus} />;
  }
  return <Badge tone="neutral">{status}</Badge>;
}

/* Donut segment colors per order status — v4 token vars (rgb(var(--c-*)))
 * so every segment flips with dark mode via the globals.css pairs, the
 * same hues the design spec's hex palette approximated (doc 31 D7). */
const STATUS_COLORS: Partial<Record<OrderStatus, string>> = {
  PENDING: "rgb(var(--c-warning))",
  CONFIRMED: "rgb(var(--c-info))",
  PROCESSING: "rgb(var(--c-chart-2))",
  PACKED: "rgb(var(--c-brand))",
  SHIPPED: "rgb(var(--c-chart-1))",
  DELIVERED: "rgb(var(--c-chart-5))",
  CANCELLED: "rgb(var(--c-text-subtle))",
  FAILED: "rgb(var(--c-danger))",
  RETURNED: "rgb(var(--c-chart-3))",
  REFUNDED: "rgb(var(--c-success))",
};

/* KPI tile in the ui StatCard's v4 visual language (icon chip, text-kpi
 * value, sparkline slot). The StatCard component itself is not used:
 * its delta chip is a trend arrow, and this page has no previous-period
 * series — a percentage there would fabricate a trend. The honest
 * secondary figures live in the PeriodStrip below the value instead
 * (same call the orders KPI panel and call-center reports made). */
function KpiCard({
  label, value, icon, accent, children, sparkline,
}: {
  label: string; value: ReactNode; icon: string; accent: string; children?: ReactNode; sparkline?: ReactNode;
}) {
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <span aria-hidden="true" className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-xl shadow-xs ${accent}`}>
          <Icon name={icon} className="h-5 w-5" />
        </span>
        {sparkline ? <span className="w-24 shrink-0 pt-1" aria-hidden="true">{sparkline}</span> : null}
      </div>
      <p className="mt-4 text-xs font-medium text-text-muted">{label}</p>
      <p className="tnum mt-0.5 text-kpi text-text-main">{value}</p>
      {children}
    </Card>
  );
}

function PeriodStrip({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
      {items.map((it) => (
        <span key={it.label} className="min-w-0 flex-1">
          <span className="block truncate text-caption text-text-subtle">{it.label}</span>
          <span className="tnum block truncate text-small font-semibold">{it.value}</span>
        </span>
      ))}
    </div>
  );
}

export default async function AdminHome() {
  const locale: Locale = await getRequestLocale();
  const s = pick(locale, ADMIN_STRINGS);

  /* Client Lite visibility (2026-12-06): the hero's Riders button
   * follows the same rule as the admin nav — rendered only when the
   * `module.rider` flag is ON or the viewer holds the developer-only
   * `feature_flags.activate` permission. Resolved server-side exactly
   * as in app/admin/layout.tsx; fail-closed on any error. */
  await ensureDbFeatureFlags();
  let canActivateModules = false;
  try {
    const token = (await cookies()).get("admin_session")?.value;
    const session = token ? await validateSessionToken(token) : null;
    canActivateModules = session?.user.permissions.includes("feature_flags.activate") ?? false;
  } catch {
    canActivateModules = false;
  }
  const showRiders = canActivateModules || featureFlags.isFeatureEnabled("module.rider");

  const data = await getDashboardData();
  const { totals } = data;

  /* Orders-by-status donut — all-time counts, real data only. */
  const statusEntries = (Object.entries(data.countsByStatus) as [OrderStatus, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const statusTotal = statusEntries.reduce((s, [, n]) => s + n, 0);
  const DONUT_R = 42;
  const DONUT_C = 2 * Math.PI * DONUT_R;
  let donutOffset = 0;
  const donutSegments = statusEntries.map(([status, n]) => {
    const frac = statusTotal > 0 ? n / statusTotal : 0;
    const seg = { status, n, frac, dash: frac * DONUT_C, offset: donutOffset };
    donutOffset += frac * DONUT_C;
    return seg;
  });

  const aovPoisha = totals.orders > 0 ? Math.round(totals.revenuePoisha / totals.orders) : 0;
  /* KPI sparklines — the REAL daily series (per-day AOV derived from
   * the same two series; a day with no orders is 0, not skipped). */
  const revenueSpark = data.dailySeries.map((d) => d.revenuePoisha);
  const ordersSpark = data.dailySeries.map((d) => d.orders);
  const aovSpark = data.dailySeries.map((d) => (d.orders > 0 ? Math.round(d.revenuePoisha / d.orders) : 0));

  /* ChartKit revenue panel — same dailySeries data the old bespoke
   * chart consumed; sparse axis labels formatted in the page locale,
   * dates anchored to Dhaka midnight like the old chart did. */
  const revenueMax = Math.max(0, ...data.dailySeries.map((d) => d.revenuePoisha));
  const dayLabelFmt = new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "short" });
  const revenueLabels = [0, 7, 14, 21, 29]
    .filter((i) => i < data.dailySeries.length)
    .map((i) => dayLabelFmt.format(new Date(`${data.dailySeries[i]!.date}T00:00:00+06:00`)));

  const pendingActions = [
    { label: s.pendingOrdersLabel, count: data.pendingCount, href: "/admin/orders?status=PENDING", icon: "Clock", accent: "bg-warning-soft text-warning-solid" },
    // The orders list accepts a single ?status= only, so the to-ship
    // row (three statuses) lands on the worklist itself, where the
    // status chips carry the per-status counts.
    { label: s.toShipLabel, count: data.toShipCount, href: "/admin/orders", icon: "Truck", accent: "bg-brand-soft text-brand-ink" },
    { label: s.pendingTrxLabel, count: data.pendingTrxReviews, href: "/admin/payments", icon: "ClipboardCheck", accent: "bg-info-soft text-info-solid" },
    { label: s.failedPaymentsLabel, count: data.failedPaymentsCount, href: "/admin/payments", icon: "CreditCard", accent: "bg-danger-soft text-danger" },
    { label: s.lowStockItemsLabel, count: data.lowStock.length, href: "/admin/inventory", icon: "TriangleAlert", accent: "bg-danger-soft text-danger" },
  ];
  const pendingTotal = pendingActions.reduce((s, a) => s + a.count, 0);

  /* Donut legend labels (doc 35 wave 3): plain text in the status
   * colour, NOT full StatusBadge pills — the legend sits next to a
   * quiet donut and the pill per row was heavier than the data.
   * Labels come from the same UI dictionary StatusBadge resolves. */
  const ui = pick(locale, UI_STRINGS);
  const statusLabels: Record<BadgeOrderStatus, string> = {
    INCOMPLETE: ui.statusIncomplete,
    PENDING: ui.statusPending,
    CONFIRMED: ui.statusConfirmed,
    PROCESSING: ui.statusProcessing,
    PACKED: ui.statusPacked,
    SHIPPED: ui.statusShipped,
    DELIVERED: ui.statusDelivered,
    CANCELLED: ui.statusCancelled,
    FAILED: ui.statusFailed,
    RETURNED: ui.statusReturned,
    REFUNDED: ui.statusRefunded,
  };

  return (
    <main>
      {/* Hero — gradient is allowed on hero/CTA only (design spec). */}
      <section className="brand-gradient relative mb-6 overflow-hidden rounded-3xl p-6 text-white shadow-lift sm:p-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-white/10" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 right-40 h-56 w-56 rounded-full bg-white/10" />
        <div className="relative">
          <p className="text-small font-medium text-white/80">{s.heroAdminLabel}</p>
          <h1 className="mt-1 text-h2">{greeting(s, locale)}!</h1>
          <p className="mt-1 max-w-xl text-small leading-relaxed text-white/90">
            {interpolate(s.heroTodaySales, { sales: formatPoisha(data.today.revenuePoisha), orders: data.today.orders })}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href="/admin/orders" className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold text-brand-700 shadow-sm transition duration-fast ease-smooth hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
              <Icon name="ShoppingCart" className="h-4 w-4" />
              {s.viewOrders}
            </Link>
            <Link href="/admin/products/new" className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/15 px-4 text-sm font-medium text-white ring-1 ring-white/40 transition duration-fast ease-smooth hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
              <Icon name="Package" className="h-4 w-4" />
              {s.addProduct}
            </Link>
            {showRiders ? (
              <Link href="/admin/riders" className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/15 px-4 text-sm font-medium text-white ring-1 ring-white/40 transition duration-fast ease-smooth hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
                <Icon name="Bike" className="h-4 w-4" />
                {s.myRiders}
              </Link>
            ) : null}
          </div>
        </div>
      </section>

      {/* Pending actions — Doc 35 wave 1: the to-do card renders
          directly under the hero, so the day's work is the first
          thing the owner reaches (on a phone it previously sat below
          the KPIs and charts). Wave 3 final order: hero → pending
          actions → KPI row → attendance → charts. */}
      <Card className="mb-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-h3">{s.toDo}</h2>
          {pendingTotal > 0 ? <Badge tone="warning">{interpolate(s.pendingBadge, { count: pendingTotal })}</Badge> : <Badge tone="success">{s.allGood}</Badge>}
        </div>
        <ul className="mt-2 grid grid-cols-1 gap-x-8 md:grid-cols-2 xl:grid-cols-3">
          {pendingActions.map((a) => (
            <li key={a.label} className="border-b border-border">
              <Link href={a.href} className="group flex items-center gap-3 rounded-xl py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
                <span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${a.accent}`}>
                  <Icon name={a.icon} className="h-[18px] w-[18px]" />
                </span>
                <span className="min-w-0 flex-1 text-small font-medium leading-snug">{a.label}</span>
                <span className="tnum text-base font-bold">{a.count}</span>
                <span aria-hidden="true" className="text-text-subtle transition group-hover:text-brand-600">
                  <Icon name="ChevronRight" className="h-4 w-4" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {/* KPI row — Doc 35 wave 3: values render statically (the
          CountUp animation was dropped on this Operate screen; an
          owner's figures should simply be there). The shared CountUp
          component is untouched and still animates on the storefront. */}
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label={s.totalSales30} value={formatPoisha(totals.revenuePoisha)} icon="Banknote" accent="bg-brand-soft text-brand-ink" sparkline={<Sparkline data={revenueSpark} color={1} />}>
          <PeriodStrip items={[
            { label: s.today, value: formatPoisha(data.today.revenuePoisha) },
            { label: s.week, value: formatPoisha(data.week.revenuePoisha) },
          ]} />
        </KpiCard>
        <KpiCard label={s.orders30} value={new Intl.NumberFormat(intlLocale(locale)).format(totals.orders)} icon="ShoppingCart" accent="bg-info-soft text-info-solid" sparkline={<Sparkline data={ordersSpark} color={4} />}>
          <PeriodStrip items={[
            { label: s.today, value: interpolate(s.ordersCount, { count: data.today.orders }) },
            { label: s.week, value: interpolate(s.ordersCount, { count: data.week.orders }) },
          ]} />
        </KpiCard>
        <KpiCard label={s.totalProfit30} value={formatPoisha(totals.grossProfitPoisha)} icon="TrendingUp" accent="bg-success-soft text-success-solid">
          <p className="mt-3 border-t border-border pt-3 text-caption text-text-muted">
            {interpolate(s.netAndUnits, { net: formatPoisha(totals.netRevenuePoisha), units: totals.units })}
          </p>
        </KpiCard>
        <KpiCard label={s.avgOrderValue} value={formatPoisha(aovPoisha)} icon="Calculator" accent="bg-warning-soft text-warning-solid" sparkline={<Sparkline data={aovSpark} color={2} />}>
          <p className="mt-3 border-t border-border pt-3 text-caption text-text-muted">
            {interpolate(s.refundAndShipping, { refund: formatPoisha(totals.refundPoisha), shipping: formatPoisha(totals.shippingPoisha) })}
          </p>
        </KpiCard>
      </div>

      {/* My attendance (ADV-27) — self-fetching card, own record only.
          Doc 35 wave 3: moved BELOW the KPI row — it is staff
          furniture, not the shop's health, so it no longer outranks
          the business figures on the owner's home. */}
      <AttendanceCard />

      {/* Bento row 1 — revenue + status donut */}
      <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-h3">{s.salesChart}</h2>
              <p className="mt-0.5 text-caption text-text-muted">
                {interpolate(s.salesChartDesc, { from: data.range.from, to: data.range.to })}
              </p>
            </div>
            <Link href="/admin/reports" className="flex min-h-[24px] items-center gap-1 rounded py-1 text-small font-semibold text-brand-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
              {s.openReport}
              <Icon name="ChevronRight" className="h-4 w-4" />
            </Link>
          </div>
          <div className="mt-4">
            <AreaChart
              data={revenueSpark}
              labels={revenueLabels}
              color={1}
              height={220}
              ariaLabel={interpolate(s.chartAria, { max: revenueMax > 0 ? formatPoisha(revenueMax) : s.chartZero })}
            />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 border-t border-border pt-4 sm:grid-cols-4">
            {[
              { label: s.grossProfit, value: formatPoisha(totals.grossProfitPoisha) },
              { label: s.netRevenue, value: formatPoisha(totals.netRevenuePoisha) },
              { label: s.refund, value: formatPoisha(totals.refundPoisha) },
              { label: s.productCost, value: formatPoisha(totals.costPoisha) },
            ].map((m) => (
              <div key={m.label}>
                <p className="text-caption text-text-subtle">{m.label}</p>
                <p className="tnum text-small font-bold">{m.value}</p>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="text-h3">{s.ordersByStatus}</h2>
          <p className="mt-0.5 text-caption text-text-muted">{s.ordersByStatusDesc}</p>
          {statusTotal === 0 ? (
            <div className="flex flex-col items-center px-2 py-10 text-center">
              <span aria-hidden="true" className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="ShoppingCart" className="h-6 w-6" />
              </span>
              <p className="mt-3 text-small font-medium">{s.noOrdersYet}</p>
              <p className="mt-1 text-caption text-text-muted">{s.noOrdersYetDesc}</p>
            </div>
          ) : (
            <>
              <div className="relative mx-auto mt-5 h-[168px] w-[168px]">
                <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
                  <circle cx="60" cy="60" r={DONUT_R} fill="none" stroke="currentColor" strokeWidth="13" opacity="0.45" className="text-border" />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.status}
                      cx="60"
                      cy="60"
                      r={DONUT_R}
                      fill="none"
                      stroke={STATUS_COLORS[seg.status] ?? "rgb(var(--c-chart-1))"}
                      strokeWidth="13"
                      strokeDasharray={`${Math.max(0, seg.dash - 2)} ${DONUT_C - Math.max(0, seg.dash - 2)}`}
                      strokeDashoffset={-seg.offset}
                    />
                  ))}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="tnum text-2xl font-bold text-text-main">{statusTotal}</span>
                  <span className="text-caption text-text-muted">{s.totalOrders}</span>
                </div>
              </div>
              <ul className="mt-4 space-y-1.5">
                {donutSegments.map((seg) => (
                  <li key={seg.status} className="flex items-center gap-2 text-small">
                    <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: STATUS_COLORS[seg.status] ?? "rgb(var(--c-chart-1))" }} />
                    <span className="min-w-0 flex-1 truncate font-medium" style={{ color: STATUS_COLORS[seg.status] ?? "rgb(var(--c-chart-1))" }}>
                      {(BADGE_STATUSES as readonly string[]).includes(seg.status)
                        ? statusLabels[seg.status as BadgeOrderStatus]
                        : seg.status}
                    </span>
                    <span className="tnum font-semibold">{seg.n}</span>
                    <span className="tnum w-11 text-right text-caption text-text-subtle">
                      {Math.round(seg.frac * 100)}%
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      {/* Bento row 2 — recent orders + side stack */}
      <div className="mb-8 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-h3">{s.recentOrders}</h2>
              <p className="mt-0.5 text-caption text-text-muted">{s.recentOrdersDesc}</p>
            </div>
            <Link href="/admin/orders" className="flex min-h-[24px] items-center gap-1 rounded py-1 text-small font-semibold text-brand-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
              {s.allOrders}
              <Icon name="ChevronRight" className="h-4 w-4" />
            </Link>
          </div>
          {data.recentOrders.length === 0 ? (
            <div className="flex flex-col items-center px-2 py-10 text-center">
              <span aria-hidden="true" className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="Inbox" className="h-6 w-6" />
              </span>
              <p className="mt-3 text-small font-medium">{s.noOrdersYetLong}</p>
              <p className="mt-1 max-w-sm text-caption text-text-muted">
                {s.noOrdersYetLongDesc}
              </p>
              <Link href="/admin/products/new" className="brand-gradient mt-4 flex min-h-11 items-center rounded-xl px-4 text-sm font-semibold text-white shadow-md transition duration-fast ease-smooth hover:opacity-95 md:min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
                {s.addProduct}
              </Link>
            </div>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {data.recentOrders.map((o) => (
                <li key={o.id}>
                  <Link href={`/admin/orders/${o.id}`} className="group flex items-center gap-3 rounded-xl py-3 transition duration-fast ease-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
                    <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-text-muted transition duration-fast ease-smooth group-hover:bg-brand-soft group-hover:text-brand-ink">
                      <Icon name="ShoppingCart" className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-small font-semibold text-brand-700">{o.orderNo}</span>
                      <span className="block truncate text-caption text-text-muted">
                        {o.customerName} · <Phone phone={o.customerPhone} />
                      </span>
                    </span>
                    {statusCell(o.status)}
                    <span className="shrink-0 text-small">
                      <Money poisha={o.totalPoisha} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          {/* Low stock */}
          <Card>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-h3">{s.lowStock}</h2>
              <Link href="/admin/inventory" className="flex min-h-[24px] items-center gap-1 rounded py-1 text-small font-semibold text-brand-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
                {s.inventory}
                <Icon name="ChevronRight" className="h-4 w-4" />
              </Link>
            </div>
            <p className="mt-0.5 text-caption text-text-muted">{interpolate(s.lowStockDesc, { threshold: data.lowStockThreshold })}</p>
            {data.lowStock.length === 0 ? (
              <p className="py-4 text-small text-text-muted">{s.noLowStock}</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.lowStock.map((row) => (
                  <li key={`${row.warehouseId}-${row.variantId}`} className="flex items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      {/* Doc 35 wave 3: product + variant NAMES lead
                          (resolved in src/reports/dashboard.ts); the
                          raw variant ID is demoted to a muted suffix
                          so the owner can actually act on the row. */}
                      <p className="truncate text-small font-medium">
                        {locale === "bn"
                          ? row.productTitleBn || row.productTitleEn
                          : row.productTitleEn || row.productTitleBn || row.variantSku || row.variantId}
                        {row.variantLabel ? (
                          <span className="text-text-muted"> — {row.variantLabel}</span>
                        ) : null}
                      </p>
                      <p className="truncate text-caption text-text-muted">
                        {s.warehouseLabel}: {row.warehouseName} · {s.reservedLabel}: {row.quantityReserved}
                        {row.variantSku ? <> · {row.variantSku}</> : null}
                        <span className="font-mono text-text-subtle"> · {row.variantId}</span>
                      </p>
                    </div>
                    <Badge tone={row.quantityAvailable === 0 ? "danger" : "warning"}>
                      <Icon name="TriangleAlert" className="h-3 w-3" />
                      {row.quantityAvailable === 0 ? s.outOfStock : interpolate(s.remaining, { count: row.quantityAvailable })}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {/* All modules — Doc 35 wave 3: the ~60-tile duplicate of the
          sidebar + ⌘K palette is GONE from the home page (it repeated
          the navigation the shell already carries, captioned with raw
          URLs, and pushed the day's work below the fold). What
          remains is one quiet row linking to the dedicated modules
          page, which keeps the full catalogue + add-on state. */}
      <Link
        href="/admin/modules"
        className="group flex min-h-[44px] items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card px-5 py-3 shadow-xs transition duration-fast ease-smooth hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      >
        <span className="min-w-0">
          <span className="block truncate text-small font-semibold">{s.allModules}</span>
          <span className="block truncate text-caption text-text-muted">{s.allModulesDesc}</span>
        </span>
        <Icon name="ChevronRight" className="h-4 w-4 shrink-0 text-text-muted transition duration-fast group-hover:text-brand-700" />
      </Link>
    </main>
  );
}
