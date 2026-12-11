"use client";

/**
 * B2B aging report card — /admin/b2b (W4, 2026-12-11, audit §3
 * High #3). STANDALONE component: fetches GET
 * /api/v1/admin/b2b/aging itself, so the coordinator only mounts
 * <B2bAgingCard /> on the page (no props to wire).
 *
 * Strings live IN THIS FILE (bn + en, the pick(locale) pattern)
 * because strings.ts is owned by the parallel W3 agent this batch;
 * the coordinator may fold them into B2B_STRINGS when mounting.
 *
 * Shows, per owing customer, the order-derived outstanding split by
 * whole days past each order's frozen due date: current / 1-30 /
 * 31-60 / 61-90 / 90+ days overdue, with a totals row. Amounts are
 * integer poisha from the API, formatted for display only.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatPoisha } from "@/components/ui/money";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";

const bn = {
  title: "বকেয়ার বয়সভিত্তিক রিপোর্ট (Aging)",
  desc: "প্রতিটি অর্ডারের নির্ধারিত পরিশোধ-তারিখ অনুযায়ী বকেয়া ভাগ করা হয়েছে — মেয়াদের মধ্যে, আর মেয়াদ পেরোনোর ১–৩০ / ৩১–৬০ / ৬১–৯০ / ৯০+ দিন। মেয়াদ পেরোনো বকেয়া থাকলে ওই গ্রাহকের নতুন ক্রেডিট অর্ডার বন্ধ থাকে।",
  asOf: "{date} তারিখ পর্যন্ত",
  refresh: "আবার লোড করুন",
  loading: "রিপোর্ট লোড হচ্ছে…",
  loadFailed: "Aging রিপোর্ট লোড করা যায়নি — আবার চেষ্টা করুন।",
  empty: "কারো বকেয়া নেই — aging রিপোর্টে দেখানোর কিছু নেই।",
  colCustomer: "গ্রাহক",
  colCurrent: "মেয়াদের মধ্যে",
  col1To30: "১–৩০ দিন মেয়াদোত্তীর্ণ",
  col31To60: "৩১–৬০ দিন",
  col61To90: "৬১–৯০ দিন",
  col90Plus: "৯০+ দিন",
  colTotal: "মোট বকেয়া",
  totalsRow: "সর্বমোট ({count} জন গ্রাহক)",
  termsLine: "শর্ত {days} দিন",
  oldestDueLine: "সবচেয়ে পুরনো মেয়াদ-তারিখ {date}",
  overdueBadge: "মেয়াদোত্তীর্ণ — ক্রেডিট বন্ধ",
  caption: "B2B বকেয়ার বয়সভিত্তিক রিপোর্ট",
};
type AgingStrings = { [K in keyof typeof bn]: string };
const en: AgingStrings = {
  title: "Outstanding aging report",
  desc: "Outstanding dues split by whole days past each order's frozen due date — current, then 1-30 / 31-60 / 61-90 / 90+ days overdue. A customer with overdue dues cannot place new credit orders until cleared.",
  asOf: "As of {date}",
  refresh: "Reload",
  loading: "Loading the report…",
  loadFailed: "Could not load the aging report — please retry.",
  empty: "Nobody owes anything — nothing to show in the aging report.",
  colCustomer: "Customer",
  colCurrent: "Current",
  col1To30: "1-30 days overdue",
  col31To60: "31-60 days",
  col61To90: "61-90 days",
  col90Plus: "90+ days",
  colTotal: "Total outstanding",
  totalsRow: "Totals ({count} customers)",
  termsLine: "Terms {days} days",
  oldestDueLine: "Oldest due date {date}",
  overdueBadge: "Overdue — credit blocked",
  caption: "B2B outstanding aging report",
};

interface AgingBuckets {
  currentPoisha: number;
  days1To30Poisha: number;
  days31To60Poisha: number;
  days61To90Poisha: number;
  days90PlusPoisha: number;
  totalPoisha: number;
}

interface AgingRow {
  b2bCustomerId: string;
  businessName: string;
  contactName: string;
  phoneMasked: string;
  paymentTermsDays: number;
  oldestDueDate: string | null;
  overdue: boolean;
  buckets: AgingBuckets;
}

interface AgingResponse {
  data?: {
    asOfDate: string;
    customers: AgingRow[];
    totals: AgingBuckets;
    owingCustomerCount: number;
    overdueCustomerCount: number;
  };
  error?: { code?: string; message?: string };
}

const BUCKET_KEYS = [
  "currentPoisha",
  "days1To30Poisha",
  "days31To60Poisha",
  "days61To90Poisha",
  "days90PlusPoisha",
  "totalPoisha",
] as const;

export function B2bAgingCard() {
  const { locale } = useLocale();
  const s = pick(locale, { bn, en });
  const [report, setReport] = useState<NonNullable<AgingResponse["data"]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/admin/b2b/aging");
      const json = (await res.json().catch(() => ({}))) as AgingResponse;
      if (!res.ok || !json.data) {
        setError(apiErrorText(json.error, locale, s.loadFailed));
        return;
      }
      setReport(json.data);
      setError(null);
    } catch {
      setError(s.loadFailed);
    } finally {
      setLoading(false);
    }
    // s is derived from locale; refetch when the language changes so
    // error text stays localized.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const bucketCell = (value: number, overdueBucket: boolean) => (
    <span
      className={`tnum font-mono ${overdueBucket && value > 0 ? "font-semibold text-danger" : ""}`}
    >
      {value > 0 ? formatPoisha(value) : "—"}
    </span>
  );

  const headers = [s.colCurrent, s.col1To30, s.col31To60, s.col61To90, s.col90Plus, s.colTotal];

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">{s.title}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-muted">{s.desc}</p>
          {report ? (
            <p className="tnum mt-1 text-xs text-text-muted">
              {interpolate(s.asOf, { date: report.asOfDate })}
            </p>
          ) : null}
        </div>
        <Button type="button" variant="outline" disabled={loading} loading={loading} onClick={() => void load()}>
          {s.refresh}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {loading && !report ? (
        <p role="status" className="text-sm text-text-muted">
          {s.loading}
        </p>
      ) : report && report.customers.length === 0 ? (
        <p className="text-sm text-text-muted">{s.empty}</p>
      ) : report ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">{s.caption}</caption>
            <thead>
              <tr className="border-b border-border text-left text-xs text-text-muted">
                <th scope="col" className="py-2 pr-3 font-medium">{s.colCustomer}</th>
                {headers.map((h) => (
                  <th key={h} scope="col" className="py-2 pr-3 text-right font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.customers.map((row) => (
                <tr key={row.b2bCustomerId} className="border-b border-border align-top">
                  <td className="py-2.5 pr-3">
                    <span className="font-medium">{row.businessName}</span>
                    {row.overdue ? (
                      <span className="ml-2">
                        <Badge tone="danger">{s.overdueBadge}</Badge>
                      </span>
                    ) : null}
                    <span className="block text-xs text-text-muted">
                      {row.contactName ? `${row.contactName} · ` : ""}
                      <span className="tnum">{row.phoneMasked}</span>
                      {" · "}
                      {interpolate(s.termsLine, { days: row.paymentTermsDays })}
                      {row.oldestDueDate
                        ? ` · ${interpolate(s.oldestDueLine, { date: row.oldestDueDate })}`
                        : ""}
                    </span>
                  </td>
                  {BUCKET_KEYS.map((key, i) => (
                    <td key={key} className="py-2.5 pr-3 text-right">
                      {bucketCell(row.buckets[key], i > 0 && i < BUCKET_KEYS.length - 1)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-2.5 pr-3">
                  {interpolate(s.totalsRow, { count: report.owingCustomerCount })}
                </td>
                {BUCKET_KEYS.map((key, i) => (
                  <td key={key} className="py-2.5 pr-3 text-right">
                    {bucketCell(report.totals[key], i > 0 && i < BUCKET_KEYS.length - 1)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
