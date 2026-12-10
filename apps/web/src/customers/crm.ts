/**
 * Customer CRM extras — Wave 2A (doc 36, item A4).
 *
 * Backs the admin customer profile tabs (Addresses / Wallet & points /
 * Notes / Activity) that used to be label-only in /admin/customers.
 *
 * Persistence choices (NO schema change this wave):
 *  - Addresses: the real `Address` table (prisma.address).
 *  - Wallet: the loyalty points ledger — balance is DERIVED by folding
 *    PointsLedgerEntry rows through src/loyalty/points (availableBalance /
 *    lifetimeEarnedPoints / customerTierForLifetimePoints (src/loyalty/tier.ts, the one customer tier)), exactly how the
 *    loyalty module itself computes it. Balances are never stored.
 *  - Notes: there is no CustomerNote table. Notes persist as ONE JSON
 *    document per customer in the Setting table under the key
 *    `customers.notes.<customerId>`, written directly via
 *    prisma.setting.upsert + invalidateSettingCache — the established
 *    doc-store pattern used by orders.workflow_stages,
 *    orders.approvals and warehouse.pick_lists (the generic
 *    setSetting() rejects unregistered keys, so doc stores write
 *    directly). Reads fail SAFE: a missing/corrupt doc = no notes.
 *  - Activity: merged from the sources that actually exist —
 *    AuditLog rows for this customer (entityType "Customer", incl.
 *    phone-access logs) and the OrderStatusHistory rows of the
 *    customer's orders. There is no other per-customer activity
 *    source in the schema; the UI labels the feed with these sources.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { invalidateSettingCache } from "@/lib/settings";
import { getAuditLogs } from "@/lib/audit";
import { loyaltyStore } from "@/loyalty/db-store";
import { customerTierForLifetimePoints } from "@/loyalty/tier";

/* ------------------------------------------------------------------ */
/* Notes (Setting doc-store, one doc per customer)                     */
/* ------------------------------------------------------------------ */

export interface CustomerNote {
  id: string;
  authorId: string;
  /** Staff display name captured at write time (names are data). */
  authorName: string;
  text: string;
  createdAt: string;
}

const MAX_NOTES_PER_CUSTOMER = 200;

const customerNoteSchema = z.object({
  id: z.string().min(1),
  authorId: z.string(),
  authorName: z.string(),
  text: z.string(),
  createdAt: z.string(),
});
const customerNotesDocSchema = z.object({ notes: z.array(customerNoteSchema) });

export function customerNotesDocKey(customerId: string): string {
  return `customers.notes.${customerId}`;
}

/** Stored notes, newest last in the doc. Never throws — corrupt = []. */
export async function loadCustomerNotes(customerId: string): Promise<CustomerNote[]> {
  try {
    const row = await prisma.setting.findUnique({ where: { key: customerNotesDocKey(customerId) } });
    if (!row || row.valueEncrypted) return [];
    const parsed = customerNotesDocSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data.notes : [];
  } catch {
    return [];
  }
}

/** Append one note. Throws on DB failure — the route reports 503
 *  rather than claiming a save that did not happen. */
export async function appendCustomerNote(input: {
  customerId: string;
  authorId: string;
  authorName: string;
  text: string;
}): Promise<CustomerNote> {
  const existing = await loadCustomerNotes(input.customerId);
  const note: CustomerNote = {
    id: randomUUID(),
    authorId: input.authorId,
    authorName: input.authorName,
    text: input.text,
    createdAt: new Date().toISOString(),
  };
  const notes = [...existing, note].slice(-MAX_NOTES_PER_CUSTOMER);
  const key = customerNotesDocKey(input.customerId);
  const value = JSON.stringify({ notes });
  await prisma.setting.upsert({
    where: { key },
    create: {
      key,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "general",
      description: "Customer CRM notes document (JSON, Wave 2A)",
      updatedById: input.authorId,
    },
    update: { value, valueEncrypted: false, updatedById: input.authorId },
  });
  invalidateSettingCache(key);
  return note;
}

/* ------------------------------------------------------------------ */
/* Profile extras: addresses + wallet + activity                       */
/* ------------------------------------------------------------------ */

export interface CustomerAddressView {
  id: string;
  label: string | null;
  division: string;
  district: string;
  upazila: string;
  union: string | null;
  addressLine: string;
  isDefault: boolean;
}

export interface CustomerWalletView {
  availablePoints: number;
  lifetimeEarnedPoints: number;
  tierNameBn: string;
  tierNameEn: string;
  recentEntries: {
    id: string;
    type: string;
    points: number;
    reason: string | null;
    orderId: string | null;
    createdAt: string;
  }[];
}

export type CustomerActivityItem =
  | {
      kind: "audit";
      at: string;
      action: string;
      reason: string | null;
    }
  | {
      kind: "order_status";
      at: string;
      orderNo: string;
      orderId: string;
      from: string | null;
      to: string;
      reason: string | null;
    };

export interface CustomerProfileExtras {
  addresses: CustomerAddressView[];
  wallet: CustomerWalletView;
  notes: CustomerNote[];
  activity: CustomerActivityItem[];
}

export async function getCustomerProfileExtras(customerId: string): Promise<CustomerProfileExtras> {
  const nowIso = new Date().toISOString();
  // Perf S2: the wallet no longer loads the customer's WHOLE points
  // ledger. Recent entries come from a bounded tail read (the UI
  // shows the last 20; 50 leaves headroom), the lifetime total is a
  // SQL aggregate, and the available balance folds only the
  // unexpired window plus a FIFO shield aggregate for the expired
  // head (loyaltyStore.getAvailableBalance — provably the same
  // figures as folding every entry; see points.ts).
  const [addressRows, entries, lifetime, available, notes, audit, historyRows] = await Promise.all([
    prisma.address.findMany({
      where: { customerId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    }),
    loyaltyStore.listRecentEntries(customerId, 50),
    loyaltyStore.getLifetimeEarnedPoints(customerId),
    loyaltyStore.getAvailableBalance(customerId, nowIso),
    loadCustomerNotes(customerId),
    getAuditLogs({ entityType: "Customer", entityId: customerId, page: 1, pageSize: 50 }),
    prisma.orderStatusHistory.findMany({
      where: { order: { customerId } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { order: { select: { orderNo: true } } },
    }),
  ]);

  const tier = customerTierForLifetimePoints(lifetime);

  const activity: CustomerActivityItem[] = [
    ...audit.rows.map(
      (r): CustomerActivityItem => ({
        kind: "audit",
        at: r.createdAt.toISOString(),
        action: r.action,
        reason: r.reason ?? null,
      }),
    ),
    ...historyRows.map(
      (h): CustomerActivityItem => ({
        kind: "order_status",
        at: h.createdAt.toISOString(),
        orderNo: h.order.orderNo,
        orderId: h.orderId,
        from: h.from ?? null,
        to: h.to,
        reason: h.reason ?? null,
      }),
    ),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  return {
    addresses: addressRows.map((a) => ({
      id: a.id,
      label: a.label ?? null,
      division: a.division,
      district: a.district,
      upazila: a.upazila,
      union: a.union ?? null,
      addressLine: a.addressLine,
      isDefault: a.isDefault,
    })),
    wallet: {
      availablePoints: available,
      lifetimeEarnedPoints: lifetime,
      tierNameBn: tier.labelBn,
      tierNameEn: tier.labelEn,
      recentEntries: [...entries]
        .slice(-20)
        .reverse()
        .map((e) => ({
          id: e.id,
          type: e.type,
          points: e.points,
          reason: e.reason ?? null,
          orderId: e.orderId ?? null,
          createdAt: e.createdAt,
        })),
    },
    // Notes tab reads newest first.
    notes: [...notes].reverse(),
    activity: activity.slice(0, 80),
  };
}
