"use client";

/**
 * B2B record-payment card — W2 of the B2B full-ready programme
 * (2026-12-11). STANDALONE component: page.tsx does not import it
 * yet (coordinator wires it in a later wave, together with passing
 * order-derived outstanding figures — see props below).
 *
 * Strings live IN THIS FILE (bn + en, same pick(locale) pattern as
 * ./strings.ts) because strings.ts is owned by the parallel W1
 * agent this batch; the coordinator may fold them into B2B_STRINGS
 * when wiring the card into the page.
 *
 * Behaviour: pick a customer with dues, enter the amount received
 * (taka, converted to integer poisha exactly — no float money),
 * method, optional reference/note and a required reason. POSTs to
 * /api/v1/admin/b2b/customers/[id]/payments, which allocates
 * oldest-due-first as real Payment rows and rejects overpayment.
 * An idempotency key is generated per attempt: retrying the same
 * unchanged form replays safely instead of double-recording; editing
 * any field starts a new attempt with a fresh key.
 */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatPoisha } from "@/components/ui/money";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";

const bn = {
  title: "B2B বকেয়া পেমেন্ট রেকর্ড করুন",
  desc: "গ্রাহকের কাছ থেকে পাওয়া টাকা এখানে রেকর্ড করুন — পুরনো বকেয়া আগে নিয়মে অর্ডারগুলোতে বরাদ্দ হবে। আংশিক পেমেন্ট চলবে; মোট বকেয়ার বেশি অঙ্ক সিস্টেম নেবে না।",
  customerLabel: "B2B গ্রাহক",
  chooseCustomer: "গ্রাহক বেছে নিন…",
  noDues: "কারো বকেয়া নেই — পেমেন্ট রেকর্ড করার কিছু নেই।",
  outstanding: "বকেয়া {amount}",
  amountLabel: "পাওয়া অঙ্ক (টাকা)",
  amountHelper: "যেমন 5000 বা 5000.50 — পয়সায় রূপান্তর হয়ে সংরক্ষিত হবে।",
  methodLabel: "মাধ্যম",
  methodCod: "নগদ (ক্যাশ সংগ্রহ)",
  methodBkash: "বিকাশ",
  methodNagad: "নগদ (মোবাইল ব্যাংকিং)",
  methodRocket: "রকেট",
  methodUpay: "উপায়",
  methodManual: "ম্যানুয়াল মোবাইল ব্যাংকিং",
  referenceLabel: "রেফারেন্স / TrxID (ঐচ্ছিক)",
  noteLabel: "নোট (ঐচ্ছিক)",
  notePlaceholder: "যেমন: ব্যাংক ট্রান্সফার, চেক নম্বর…",
  reasonLabel: "কারণ",
  reasonHelper: "কারণ অডিট লগে রাখা বাধ্যতামূলক।",
  reasonPlaceholder: "যেমন: গ্রাহক মার্চের বকেয়ার আংশিক পরিশোধ করেছেন",
  submit: "পেমেন্ট রেকর্ড করুন",
  submitting: "রেকর্ড হচ্ছে…",
  invalidAmount: "অঙ্কটি ঠিক নয় — টাকায় ধনাত্মক সংখ্যা দিন (সর্বোচ্চ ২ দশমিক ঘর)।",
  exceedsDue: "অঙ্কটি এই গ্রাহকের মোট বকেয়ার ({amount}) বেশি — সিস্টেম বেশি টাকা নেবে না, অঙ্কটি ঠিক করুন।",
  reasonRequired: "কারণ লিখুন — অডিট লগের জন্য আবশ্যক।",
  customerRequired: "আগে গ্রাহক বেছে নিন।",
  recorded: "পেমেন্ট রেকর্ড হয়েছে — {business}-এর বকেয়া এখন {amount}।",
  replayed: "এই পেমেন্টটি আগেই রেকর্ড হয়েছিল — দুবার গোনা হয়নি। বকেয়া এখন {amount}।",
  allocationLine: "অর্ডার {orderNo}: {amount} বরাদ্দ, বাকি {remaining}",
  failed: "পেমেন্ট রেকর্ড করা যায়নি — আবার চেষ্টা করুন।",
  networkError: "নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন।",
  viewOnly: "আপনার b2b.manage অনুমতি নেই — পেমেন্ট রেকর্ড করা যাবে না।",
};
type RecordPaymentStrings = { [K in keyof typeof bn]: string };
const en: RecordPaymentStrings = {
  title: "Record a B2B due payment",
  desc: "Record money received from a buyer — it is allocated across their orders oldest-due-first. Partial payments are fine; more than the total outstanding is refused.",
  customerLabel: "B2B customer",
  chooseCustomer: "Choose a customer…",
  noDues: "Nobody has outstanding dues — nothing to record.",
  outstanding: "Outstanding {amount}",
  amountLabel: "Amount received (taka)",
  amountHelper: "e.g. 5000 or 5000.50 — stored as integer poisha.",
  methodLabel: "Method",
  methodCod: "Cash (collected)",
  methodBkash: "bKash",
  methodNagad: "Nagad (mobile banking)",
  methodRocket: "Rocket",
  methodUpay: "Upay",
  methodManual: "Manual mobile banking",
  referenceLabel: "Reference / TrxID (optional)",
  noteLabel: "Note (optional)",
  notePlaceholder: "e.g. bank transfer, cheque number…",
  reasonLabel: "Reason",
  reasonHelper: "The reason is written to the audit log — required.",
  reasonPlaceholder: "e.g. Buyer paid part of the March dues",
  submit: "Record payment",
  submitting: "Recording…",
  invalidAmount: "That amount is not valid — enter a positive taka amount (max 2 decimal places).",
  exceedsDue: "That exceeds this customer's total outstanding ({amount}) — the system will not take more; correct the amount.",
  reasonRequired: "Write a reason — it is required for the audit log.",
  customerRequired: "Choose a customer first.",
  recorded: "Payment recorded — {business} now owes {amount}.",
  replayed: "This payment was already recorded — not counted twice. Outstanding is now {amount}.",
  allocationLine: "Order {orderNo}: {amount} allocated, {remaining} remains",
  failed: "The payment could not be recorded — please retry.",
  networkError: "Network error — please retry.",
  viewOnly: "You do not hold b2b.manage — payments cannot be recorded.",
};
const RECORD_PAYMENT_STRINGS = { bn, en } as const;

export interface RecordPaymentCustomerOption {
  id: string;
  businessName: string;
  contactName?: string;
  /** Order-derived outstanding, integer poisha (src/b2b/balances.ts
   *  via the overview API or b2bOutstandingByPhone on the server). */
  outstandingPoisha: number;
}

export interface B2bRecordPaymentCardProps {
  customers: RecordPaymentCustomerOption[];
  /** False renders the card read-only with an explanation (view-only
   *  staff). Defaults to true; the API still enforces b2b.manage. */
  canManage?: boolean;
}

const METHODS = [
  { value: "COD", labelKey: "methodCod" },
  { value: "BKASH", labelKey: "methodBkash" },
  { value: "NAGAD", labelKey: "methodNagad" },
  { value: "ROCKET", labelKey: "methodRocket" },
  { value: "UPAY", labelKey: "methodUpay" },
  { value: "MANUAL_MOBILE_BANKING", labelKey: "methodManual" },
] as const;

const inputCls =
  "tnum min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-brand-500";

/** Taka text -> integer poisha, exactly (no float money). Null when
 *  the text is not a positive amount with at most 2 decimal places. */
export function takaTextToPoisha(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const poisha = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return Number.isSafeInteger(poisha) && poisha > 0 ? poisha : null;
}

interface RecordPaymentResponse {
  data?: {
    replayed?: boolean;
    outstandingAfterPoisha?: number;
    allocations?: Array<{
      orderNo: string;
      amountPoisha: number;
      remainingAfterPoisha: number;
    }>;
  };
  error?: { code?: string; message?: string };
}

export function B2bRecordPaymentCard({ customers, canManage = true }: B2bRecordPaymentCardProps) {
  const { locale } = useLocale();
  const s = pick(locale, RECORD_PAYMENT_STRINGS);
  const router = useRouter();
  const dueCustomers = useMemo(
    () => customers.filter((c) => c.outstandingPoisha > 0),
    [customers],
  );
  const [customerId, setCustomerId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [method, setMethod] = useState<string>("COD");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; lines: string[] } | null>(null);

  const selected = dueCustomers.find((c) => c.id === customerId) ?? null;

  // Any edit after an attempt is a NEW payment attempt — fresh key,
  // so the server never sees one key with two different amounts.
  function edited<T>(setter: (value: T) => void) {
    return (value: T) => {
      setter(value);
      setIdempotencyKey(crypto.randomUUID());
      setResult(null);
    };
  }

  async function submit() {
    setError(null);
    setResult(null);
    if (!selected) {
      setError(s.customerRequired);
      return;
    }
    const amountPoisha = takaTextToPoisha(amountText);
    if (amountPoisha === null) {
      setError(s.invalidAmount);
      return;
    }
    if (amountPoisha > selected.outstandingPoisha) {
      setError(
        interpolate(s.exceedsDue, { amount: formatPoisha(selected.outstandingPoisha) }),
      );
      return;
    }
    if (reason.trim() === "") {
      setError(s.reasonRequired);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/admin/b2b/customers/${selected.id}/payments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amountPoisha,
          method,
          reason: reason.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(reference.trim() ? { reference: reference.trim() } : {}),
          idempotencyKey,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as RecordPaymentResponse;
      if (!res.ok || !body.data) {
        setError(apiErrorText(body.error, locale, s.failed));
        return;
      }
      const after = body.data.outstandingAfterPoisha ?? 0;
      setResult({
        text: body.data.replayed
          ? interpolate(s.replayed, { amount: formatPoisha(after) })
          : interpolate(s.recorded, {
              business: selected.businessName,
              amount: formatPoisha(after),
            }),
        lines: (body.data.allocations ?? []).map((a) =>
          interpolate(s.allocationLine, {
            orderNo: a.orderNo,
            amount: formatPoisha(a.amountPoisha),
            remaining: formatPoisha(a.remainingAfterPoisha),
          }),
        ),
      });
      // Success: clear the money fields and arm a fresh key; the
      // refreshed page data carries the new outstanding figures.
      setAmountText("");
      setReference("");
      setNote("");
      setReason("");
      setIdempotencyKey(crypto.randomUUID());
      router.refresh();
    } catch {
      setError(s.networkError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold text-text-main">{s.title}</h2>
      <p className="mt-1 text-sm text-text-muted">{s.desc}</p>
      {!canManage ? (
        <p role="status" className="mt-3 text-sm text-text-muted">{s.viewOnly}</p>
      ) : dueCustomers.length === 0 ? (
        <p role="status" className="mt-3 text-sm text-text-muted">{s.noDues}</p>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.customerLabel}</span>
            <select
              className={inputCls}
              value={customerId}
              onChange={(e) => edited(setCustomerId)(e.target.value)}
            >
              <option value="">{s.chooseCustomer}</option>
              {dueCustomers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.businessName}
                  {c.contactName ? ` — ${c.contactName}` : ""} (
                  {interpolate(s.outstanding, { amount: formatPoisha(c.outstandingPoisha) })})
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.amountLabel}</span>
            <Input
              inputMode="decimal"
              value={amountText}
              onChange={(e) => edited(setAmountText)(e.target.value)}
              placeholder="5000.00"
            />
            <span className="mt-1 block text-xs text-text-muted">{s.amountHelper}</span>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.methodLabel}</span>
            <select
              className={inputCls}
              value={method}
              onChange={(e) => edited(setMethod)(e.target.value)}
            >
              {METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {s[m.labelKey]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.referenceLabel}</span>
            <Input
              value={reference}
              onChange={(e) => edited(setReference)(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.noteLabel}</span>
            <Input
              value={note}
              onChange={(e) => edited(setNote)(e.target.value)}
              placeholder={s.notePlaceholder}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-text-main">{s.reasonLabel}</span>
            <Input
              value={reason}
              onChange={(e) => edited(setReason)(e.target.value)}
              placeholder={s.reasonPlaceholder}
            />
            <span className="mt-1 block text-xs text-text-muted">{s.reasonHelper}</span>
          </label>
          <div className="sm:col-span-2">
            <Button
              type="button"
              disabled={busy}
              onClick={submit}
              className="min-h-11"
            >
              {busy ? s.submitting : s.submit}
            </Button>
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">{error}</p>
      ) : null}
      {result ? (
        <div role="status" className="mt-3 text-sm text-success-solid">
          <p>{result.text}</p>
          {result.lines.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-text-muted">
              {result.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
