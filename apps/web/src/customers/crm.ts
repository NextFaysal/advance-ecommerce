/**
 * Customer CRM extras — Wave 2A (doc 36, item A4) + CRM programme W3
 * 360° profile (2026-12-11).
 *
 * Backs the admin customer profile tabs. Every section reads REAL
 * rows; empty means empty (the UI says so) — nothing is estimated:
 *  - Addresses: the real `Address` table.
 *  - Wallet: loyalty points ledger fold (never stored) + store-credit
 *    balance column. Points are gated on module.loyalty (W3): flag OFF
 *    hides the points section, store credit always shows.
 *  - Notes: the CustomerNote TABLE (pinned first). Legacy Setting-JSON
 *    notes are lazily imported once per customer on first read
 *    (idempotent marker + reused legacy ids with skipDuplicates); if
 *    the import fails the legacy doc is read directly as fallback, so
 *    notes never vanish behind a failed migration.
 *  - Risk: derived only from stored data — Customer.blocked +
 *    FraudListEntry rows (source + reason), order outcome counts
 *    (success% null = new customer, never 100%), COD return rate, and
 *    recent flagged orders with their persisted fraudReasons snapshot
 *    (NULL = "reasons not stored", said honestly). No invented score:
 *    the level's source is returned alongside it.
 *  - Inbox / call-center / tickets / reviews: real FK rows; inbox and
 *    call tasks ALSO surface pre-link rows matched by phone, labelled
 *    matchedBy:"phone" ("ফোন মিলিয়ে") so staff never mistake a
 *    phone match for a hard link.
 *  - Cross-links: B2B buyer / reseller / vendor / affiliate matched
 *    by phone (email where the table has one) — separate silos joined
 *    by phone, labelled as such (audit §7).
 *  - Referral: own code, referred customers (phones masked at this
 *    data layer), reward summary from Referral rows + points ledger.
 *  - Consent: the four marketing channels + source + updatedAt.
 *  - POS: PosSale rows linked to the customer (count/total/last).
 *  - Activity: AuditLog (entityType "Customer") + order status history.
 *
 * Masking: this module never returns a full phone. Referred-customer
 * phones are masked here; the profile customer's own phone is owned
 * by the detail route (view_full_phone + audit), not this payload.
 */
import { prisma } from "@advance-ecommerce/db";
import { invalidateSettingCache } from "@/lib/settings";
import { getAuditLogs } from "@/lib/audit";
import { maskPhone } from "@/checkout/validation";
import { parseFraudReasons, type FraudReasonsSnapshot } from "@/fraud/reasons";
import { loyaltyStore } from "@/loyalty/db-store";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { customerTierForLifetimePoints } from "@/loyalty/tier";
import { loadCustomerTierLadder } from "@/loyalty/tier-server";
import { isPlaceholderPhone } from "./admin-core";

/* ------------------------------------------------------------------ */
/* Notes (CustomerNote table + one-time legacy JSON import)            */
/* ------------------------------------------------------------------ */

export interface CustomerNoteView {
  id: string;
  authorId: string | null;
  authorName: string;
  text: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Back-compat alias (Wave 2A name). */
export type CustomerNote = CustomerNoteView;

/** Legacy Setting-JSON note shape (pre-W3 doc store). Merge still
 *  moves these docs, so the shape must stay exactly this. */
export interface LegacyCustomerNote {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: string;
}

const legacyNoteSchema = {
  parse(value: unknown): LegacyCustomerNote[] {
    if (!value || typeof value !== "object") return [];
    const notes = (value as { notes?: unknown }).notes;
    if (!Array.isArray(notes)) return [];
    const out: LegacyCustomerNote[] = [];
    for (const raw of notes) {
      if (!raw || typeof raw !== "object") continue;
      const n = raw as Record<string, unknown>;
      if (typeof n.id !== "string" || typeof n.text !== "string") continue;
      out.push({
        id: n.id,
        authorId: typeof n.authorId === "string" ? n.authorId : "",
        authorName: typeof n.authorName === "string" ? n.authorName : "",
        text: n.text,
        createdAt: typeof n.createdAt === "string" ? n.createdAt : new Date(0).toISOString(),
      });
    }
    return out;
  },
};

export function customerNotesDocKey(customerId: string): string {
  return `customers.notes.${customerId}`;
}

function customerNotesMigratedKey(customerId: string): string {
  return `customers.notes.${customerId}.migrated`;
}

/** Legacy doc notes, oldest first as stored. Never throws. */
export async function loadLegacyCustomerNotes(
  customerId: string,
): Promise<LegacyCustomerNote[]> {
  try {
    const row = await prisma.setting.findUnique({
      where: { key: customerNotesDocKey(customerId) },
    });
    if (!row || row.valueEncrypted) return [];
    return legacyNoteSchema.parse(JSON.parse(row.value));
  } catch {
    return [];
  }
}

/**
 * One-time lazy import of legacy JSON notes into CustomerNote.
 * Idempotent twice over: a marker Setting stops re-runs, and legacy
 * note ids are reused as row ids with skipDuplicates so a crash
 * between insert and marker can never double-import. Returns false
 * when the import could not run — callers then fall back to reading
 * the legacy doc directly (notes stay visible, honestly unmigrated).
 */
export async function ensureLegacyNotesImported(customerId: string): Promise<boolean> {
  try {
    const marker = await prisma.setting.findUnique({
      where: { key: customerNotesMigratedKey(customerId) },
      select: { key: true },
    });
    if (marker) return true;
    const legacy = await loadLegacyCustomerNotes(customerId);
    if (legacy.length > 0) {
      await prisma.customerNote.createMany({
        data: legacy.map((n) => ({
          id: n.id,
          customerId,
          body: n.text,
          pinned: false,
          authorId: n.authorId || null,
          authorName: n.authorName || null,
          createdAt: new Date(n.createdAt),
        })),
        skipDuplicates: true,
      });
    }
    const key = customerNotesMigratedKey(customerId);
    await prisma.setting.upsert({
      where: { key },
      create: {
        key,
        value: "1",
        valueEncrypted: false,
        isPublic: false,
        category: "general",
        description: "Legacy customer notes imported into CustomerNote (CRM W3)",
      },
      update: { value: "1", valueEncrypted: false },
    });
    invalidateSettingCache(key);
    return true;
  } catch {
    return false;
  }
}

function noteRowToView(row: {
  id: string;
  body: string;
  pinned: boolean;
  authorId: string | null;
  authorName: string | null;
  createdAt: Date;
  updatedAt: Date;
}): CustomerNoteView {
  return {
    id: row.id,
    authorId: row.authorId,
    authorName: row.authorName ?? "",
    text: row.body,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Notes, pinned first then newest. Imports legacy notes on first
 *  read; on import failure serves the legacy doc (newest first). */
export async function loadCustomerNotes(customerId: string): Promise<CustomerNoteView[]> {
  const imported = await ensureLegacyNotesImported(customerId);
  if (!imported) {
    const legacy = await loadLegacyCustomerNotes(customerId);
    return [...legacy].reverse().map((n) => ({
      id: n.id,
      authorId: n.authorId || null,
      authorName: n.authorName,
      text: n.text,
      pinned: false,
      createdAt: n.createdAt,
      updatedAt: n.createdAt,
    }));
  }
  const rows = await prisma.customerNote.findMany({
    where: { customerId },
    orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
    take: 200,
  });
  return rows.map(noteRowToView);
}

/** Append one note to the table. Throws on DB failure — the route
 *  reports 503 rather than claiming a save that did not happen. */
export async function appendCustomerNote(input: {
  customerId: string;
  authorId: string;
  authorName: string;
  text: string;
}): Promise<CustomerNoteView> {
  await ensureLegacyNotesImported(input.customerId);
  const row = await prisma.customerNote.create({
    data: {
      customerId: input.customerId,
      body: input.text,
      authorId: input.authorId,
      authorName: input.authorName || null,
    },
  });
  return noteRowToView(row);
}

export async function updateCustomerNote(input: {
  customerId: string;
  noteId: string;
  text?: string;
  pinned?: boolean;
}): Promise<CustomerNoteView | null> {
  await ensureLegacyNotesImported(input.customerId);
  const existing = await prisma.customerNote.findFirst({
    where: { id: input.noteId, customerId: input.customerId },
    select: { id: true },
  });
  if (!existing) return null;
  const row = await prisma.customerNote.update({
    where: { id: existing.id },
    data: {
      ...(input.text !== undefined ? { body: input.text } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    },
  });
  return noteRowToView(row);
}

export async function deleteCustomerNote(input: {
  customerId: string;
  noteId: string;
}): Promise<boolean> {
  await ensureLegacyNotesImported(input.customerId);
  const res = await prisma.customerNote.deleteMany({
    where: { id: input.noteId, customerId: input.customerId },
  });
  return res.count > 0;
}

/* ------------------------------------------------------------------ */
/* Profile extras: 360° sections                                       */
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
  /** module.loyalty state — points UI renders only when true (W3). */
  loyaltyEnabled: boolean;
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
  /** Store credit is core CRM, not loyalty-gated (W7: real adjust
   *  + history; permission customers.edit). */
  storeCreditBalancePoisha: number;
  storeCreditEntries: {
    id: string;
    deltaPoisha: number;
    balanceAfterPoisha: number;
    reason: string;
    refType: string | null;
    refId: string | null;
    createdAt: string;
  }[];
  /** Server-computed: viewer holds customers.edit. */
  canAdjustStoreCredit: boolean;
  /** Server-computed: viewer holds loyalty.manage AND flag is ON. */
  canAdjustPoints: boolean;
}

export type CustomerActivityItem =
  | { kind: "audit"; at: string; action: string; reason: string | null }
  | {
      kind: "order_status";
      at: string;
      orderNo: string;
      orderId: string;
      from: string | null;
      to: string;
      reason: string | null;
    };

export interface FlaggedOrderView {
  id: string;
  orderNo: string;
  status: string;
  totalPoisha: number;
  riskScore: number;
  createdAt: string;
  /** Persisted snapshot, or null = placed before W3 / unscored path. */
  fraud: FraudReasonsSnapshot | null;
}

export interface CustomerRiskView {
  level: "Low" | "Medium" | "High" | "Unknown";
  /** Where the level came from — UI labels it, never a bare score. */
  levelSource:
    | "customer_blocked"
    | "blacklist"
    | "latest_assessment"
    | "order_history"
    | "no_history";
  blocked: boolean;
  blacklistReason: string | null;
  fraudListEntries: {
    id: string;
    listType: string;
    entryType: string;
    /** "customer_block" mirror vs manual entry vs automation. */
    source: string | null;
    reason: string | null;
    createdAt: string;
  }[];
  /** Delivered / (delivered+cancelled+returned); null = new customer. */
  successRatePercent: number | null;
  deliveredOrders: number;
  cancelledOrders: number;
  returnedOrders: number;
  totalOrders: number;
  /** COD orders returned / COD orders completed; null = no COD history. */
  codReturnRatePercent: number | null;
  codCompletedOrders: number;
  codReturnedOrders: number;
  latestAssessment: (FraudReasonsSnapshot & { orderNo: string; orderId: string }) | null;
  flaggedOrders: FlaggedOrderView[];
  /** duplicate_order signal firings in the last 50 assessed orders. */
  duplicateSignals: { count: number; lastAt: string | null; assessedOrders: number };
}

export interface InboxThreadView {
  id: string;
  channel: string;
  status: string;
  customerName: string | null;
  lastMessageAt: string;
  matchedBy: "customer" | "phone";
}

export interface CallTaskView {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  orderId: string | null;
  note: string | null;
  callbackAt: string | null;
  createdAt: string;
  matchedBy: "customer" | "phone";
}

export interface SupportTicketView {
  id: string;
  subject: string;
  status: string;
  orderId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerReviewView {
  id: string;
  productId: string;
  productNameBn: string | null;
  productNameEn: string | null;
  rating: number;
  title: string | null;
  status: string;
  createdAt: string;
}

export interface CrossLinkView {
  kind: "b2b" | "reseller" | "vendor" | "affiliate";
  id: string;
  name: string;
  status: string;
  matchedBy: "phone" | "email";
  href: string;
}

export interface ReferralView {
  referralCode: string | null;
  referred: {
    customerId: string;
    name: string;
    phoneMasked: string;
    status: string;
    referrerRewardPoints: number;
    createdAt: string;
    qualifiedAt: string | null;
  }[];
  /** Sum of referrer rewards on QUALIFIED/REWARDED referrals. */
  earnedRewardPoints: number;
  pendingCount: number;
}

export interface ConsentView {
  sms: boolean;
  email: boolean;
  whatsapp: boolean;
  push: boolean;
  source: string | null;
  updatedAt: string | null;
}

export interface PosHistoryView {
  saleCount: number;
  totalPoisha: number;
  lastSaleAt: string | null;
  recent: { id: string; receiptNo: string; totalPoisha: number; createdAt: string }[];
}

export interface CustomerProfileExtras {
  addresses: CustomerAddressView[];
  wallet: CustomerWalletView;
  notes: CustomerNoteView[];
  activity: CustomerActivityItem[];
  risk: CustomerRiskView;
  inbox: InboxThreadView[];
  callTasks: CallTaskView[];
  tickets: SupportTicketView[];
  reviews: CustomerReviewView[];
  crossLinks: CrossLinkView[];
  referral: ReferralView;
  consent: ConsentView;
  pos: PosHistoryView;
  /** Server-computed write gates so the UI hides what would 403. */
  canEditNotes: boolean;
}

const COMPLETED_STATUSES = ["DELIVERED", "CANCELLED", "RETURNED"] as const;

export async function getCustomerProfileExtras(
  customerId: string,
  viewerPermissions: readonly string[] = [],
): Promise<CustomerProfileExtras> {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, deletedAt: null },
    select: {
      id: true,
      phone: true,
      email: true,
      blocked: true,
      blacklistReason: true,
      referralCode: true,
      storeCreditBalancePoisha: true,
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      marketingConsentPush: true,
      consentSource: true,
      consentUpdatedAt: true,
    },
  });
  if (!customer) throw new Error("Customer not found");
  const phone = customer.phone;
  const dialable = !isPlaceholderPhone(phone);
  const masked = dialable ? maskPhone(phone) : null;
  const nowIso = new Date().toISOString();
  const loyaltyEnabled = await isLoyaltyEnabled();

  const [
    addressRows,
    entries,
    lifetime,
    available,
    notes,
    audit,
    historyRows,
    statusGroups,
    codGroups,
    flaggedRows,
    recentOrders,
    fraudEntries,
    inboxLinked,
    inboxPhone,
    callLinked,
    tickets,
    reviews,
    b2b,
    reseller,
    vendors,
    affiliate,
    referrals,
    posAgg,
    posRecent,
    storeCreditRows,
  ] = await Promise.all([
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
    prisma.order.groupBy({
      by: ["status"],
      where: { customerId },
      _count: { _all: true },
    }),
    prisma.order.groupBy({
      by: ["status"],
      where: { customerId, paymentMethod: "COD" },
      _count: { _all: true },
    }),
    prisma.order.findMany({
      where: { customerId, riskScore: { gte: 40 } },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true, orderNo: true, status: true, totalPoisha: true,
        riskScore: true, fraudReasons: true, createdAt: true,
      },
    }),
    prisma.order.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, orderNo: true, fraudReasons: true, createdAt: true },
    }),
    dialable
      ? prisma.fraudListEntry.findMany({
          where: {
            OR: [{ customerId }, { entryType: "phone", value: phone }],
          },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      : prisma.fraudListEntry.findMany({
          where: { customerId },
          orderBy: { createdAt: "desc" },
          take: 20,
        }),
    prisma.inboxConversation.findMany({
      where: { customerId },
      orderBy: { lastMessageAt: "desc" },
      take: 20,
      select: {
        id: true, channel: true, status: true, customerName: true, lastMessageAt: true,
      },
    }),
    masked
      ? prisma.inboxConversation.findMany({
          where: { customerId: null, customerPhoneMasked: masked },
          orderBy: { lastMessageAt: "desc" },
          take: 20,
          select: {
            id: true, channel: true, status: true, customerName: true, lastMessageAt: true,
          },
        })
      : Promise.resolve([]),
    prisma.callTask.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true, kind: true, status: true, attempts: true, orderId: true,
        note: true, callbackAt: true, createdAt: true,
      },
    }),
    prisma.supportTicket.findMany({
      where: { customerId },
      orderBy: { updatedAt: "desc" },
      take: 20,
      select: {
        id: true, subject: true, status: true, orderId: true,
        createdAt: true, updatedAt: true,
      },
    }),
    prisma.review.findMany({
      where: { customerId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true, productId: true, rating: true, title: true, status: true,
        createdAt: true, product: { select: { titleBn: true, titleEn: true } },
      },
    }),
    dialable
      ? prisma.b2bCustomer.findFirst({
          where: { phone, deletedAt: null },
          select: { id: true, companyName: true, status: true },
        })
      : Promise.resolve(null),
    dialable
      ? prisma.reseller.findFirst({
          where: { phone },
          select: { id: true, name: true, status: true },
        })
      : Promise.resolve(null),
    dialable || customer.email
      ? prisma.vendor.findMany({
          where: {
            deletedAt: null,
            OR: [
              ...(dialable ? [{ phone }] : []),
              ...(customer.email ? [{ email: customer.email }] : []),
            ],
          },
          take: 5,
          select: { id: true, name: true, status: true, phone: true, email: true },
        })
      : Promise.resolve([]),
    dialable || customer.email
      ? prisma.affiliatePartner.findFirst({
          where: {
            deletedAt: null,
            OR: [
              ...(dialable ? [{ phone }] : []),
              ...(customer.email ? [{ email: customer.email }] : []),
            ],
          },
          select: { id: true, name: true, status: true, phone: true },
        })
      : Promise.resolve(null),
    prisma.referral.findMany({
      where: { referrerId: customerId },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.posSale.aggregate({
      where: { customerId },
      _count: { _all: true },
      _sum: { totalPoisha: true },
      _max: { createdAt: true },
    }),
    prisma.posSale.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { id: true, receiptNo: true, totalPoisha: true, createdAt: true },
    }),
    prisma.storeCreditLedgerEntry.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);

  // Call tasks created before CallTask.customerId existed: matched by
  // the phone stored on MANUAL/abandoned tasks, or by belonging to one
  // of this customer's orders. Labelled phone-matched, never merged
  // silently into the linked list.
  const callPhone = dialable
    ? await prisma.callTask.findMany({
        where: {
          customerId: null,
          OR: [
            { customerPhone: phone },
            ...(recentOrders.length > 0
              ? [{ orderId: { in: recentOrders.map((o) => o.id) } }]
              : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true, kind: true, status: true, attempts: true, orderId: true,
          note: true, callbackAt: true, createdAt: true,
        },
      })
    : [];

  // Referred customers (masked phones — data-layer masking).
  const refereeIds = referrals.map((r) => r.refereeId);
  const referees = refereeIds.length
    ? await prisma.customer.findMany({
        where: { id: { in: refereeIds } },
        select: { id: true, name: true, phone: true },
      })
    : [];
  const refereeById = new Map(referees.map((c) => [c.id, c]));

  /* ---- risk derivation (stored data only) ---- */
  const countOf = (groups: typeof statusGroups, status: string) =>
    groups.find((g) => g.status === status)?._count._all ?? 0;
  const delivered = countOf(statusGroups, "DELIVERED");
  const cancelled = countOf(statusGroups, "CANCELLED");
  const returned = countOf(statusGroups, "RETURNED");
  const totalOrders = statusGroups.reduce((sum, g) => sum + g._count._all, 0);
  const completed = delivered + cancelled + returned;
  const successRatePercent =
    completed === 0 ? null : Math.round((delivered / completed) * 100);
  const codCompleted = COMPLETED_STATUSES.reduce(
    (sum, s) => sum + countOf(codGroups, s),
    0,
  );
  const codReturned = countOf(codGroups, "RETURNED");
  const codReturnRatePercent =
    codCompleted === 0 ? null : Math.round((codReturned / codCompleted) * 100);

  const assessed = recentOrders
    .map((o) => ({ order: o, fraud: parseFraudReasons(o.fraudReasons) }))
    .filter((x): x is { order: (typeof recentOrders)[number]; fraud: FraudReasonsSnapshot } =>
      x.fraud !== null,
    );
  const latest = assessed[0] ?? null;
  const duplicateHits = assessed.filter((x) =>
    x.fraud.reasons.some((r) => r.signal === "duplicate_order"),
  );
  const blacklistEntries = fraudEntries.filter((e) => e.listType === "blacklist");
  const manualBlacklist = blacklistEntries.some((e) => e.source !== "customer_block");

  let level: CustomerRiskView["level"];
  let levelSource: CustomerRiskView["levelSource"];
  if (customer.blocked) {
    level = "High";
    levelSource = "customer_blocked";
  } else if (manualBlacklist) {
    level = "High";
    levelSource = "blacklist";
  } else if (latest) {
    level = latest.fraud.level;
    levelSource = "latest_assessment";
  } else if (completed >= 3 && successRatePercent !== null) {
    level = successRatePercent < 50 ? "High" : successRatePercent < 70 ? "Medium" : "Low";
    levelSource = "order_history";
  } else if (completed > 0) {
    level = "Low";
    levelSource = "order_history";
  } else {
    level = "Unknown";
    levelSource = "no_history";
  }

  const tier = customerTierForLifetimePoints(lifetime, await loadCustomerTierLadder());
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

  const crossLinks: CrossLinkView[] = [];
  if (b2b) {
    crossLinks.push({
      kind: "b2b", id: b2b.id, name: b2b.companyName, status: b2b.status,
      matchedBy: "phone", href: "/admin/b2b",
    });
  }
  if (reseller) {
    crossLinks.push({
      kind: "reseller", id: reseller.id, name: reseller.name, status: reseller.status,
      matchedBy: "phone", href: "/admin/resellers",
    });
  }
  for (const v of vendors) {
    crossLinks.push({
      kind: "vendor", id: v.id, name: v.name, status: v.status,
      matchedBy: dialable && v.phone === phone ? "phone" : "email",
      href: "/admin/vendors",
    });
  }
  if (affiliate) {
    crossLinks.push({
      kind: "affiliate", id: affiliate.id, name: affiliate.name, status: affiliate.status,
      matchedBy: dialable && affiliate.phone === phone ? "phone" : "email",
      href: "/admin/loyalty",
    });
  }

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
      loyaltyEnabled,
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
      storeCreditBalancePoisha: customer.storeCreditBalancePoisha,
      storeCreditEntries: storeCreditRows.map((e) => ({
        id: e.id,
        deltaPoisha: e.deltaPoisha,
        balanceAfterPoisha: e.balanceAfterPoisha,
        reason: e.reason,
        refType: e.refType,
        refId: e.refId,
        createdAt: e.createdAt.toISOString(),
      })),
      canAdjustStoreCredit: viewerPermissions.includes("customers.edit"),
      canAdjustPoints: loyaltyEnabled && viewerPermissions.includes("loyalty.manage"),
    },
    notes,
    activity: activity.slice(0, 80),
    risk: {
      level,
      levelSource,
      blocked: customer.blocked,
      blacklistReason: customer.blacklistReason,
      fraudListEntries: fraudEntries.map((e) => ({
        id: e.id,
        listType: e.listType,
        entryType: e.entryType,
        source: e.source,
        reason: e.reason,
        createdAt: e.createdAt.toISOString(),
      })),
      successRatePercent,
      deliveredOrders: delivered,
      cancelledOrders: cancelled,
      returnedOrders: returned,
      totalOrders,
      codReturnRatePercent,
      codCompletedOrders: codCompleted,
      codReturnedOrders: codReturned,
      latestAssessment: latest
        ? { ...latest.fraud, orderNo: latest.order.orderNo, orderId: latest.order.id }
        : null,
      flaggedOrders: flaggedRows.map((o) => ({
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        totalPoisha: o.totalPoisha,
        riskScore: o.riskScore,
        createdAt: o.createdAt.toISOString(),
        fraud: parseFraudReasons(o.fraudReasons),
      })),
      duplicateSignals: {
        count: duplicateHits.length,
        lastAt: duplicateHits[0]?.order.createdAt.toISOString() ?? null,
        assessedOrders: assessed.length,
      },
    },
    inbox: [
      ...inboxLinked.map((c) => ({
        id: c.id, channel: c.channel, status: c.status,
        customerName: c.customerName, lastMessageAt: c.lastMessageAt.toISOString(),
        matchedBy: "customer" as const,
      })),
      ...inboxPhone.map((c) => ({
        id: c.id, channel: c.channel, status: c.status,
        customerName: c.customerName, lastMessageAt: c.lastMessageAt.toISOString(),
        matchedBy: "phone" as const,
      })),
    ],
    callTasks: [
      ...callLinked.map((t) => ({
        id: t.id, kind: t.kind, status: t.status, attempts: t.attempts,
        orderId: t.orderId, note: t.note,
        callbackAt: t.callbackAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(), matchedBy: "customer" as const,
      })),
      ...callPhone.map((t) => ({
        id: t.id, kind: t.kind, status: t.status, attempts: t.attempts,
        orderId: t.orderId, note: t.note,
        callbackAt: t.callbackAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(), matchedBy: "phone" as const,
      })),
    ],
    tickets: tickets.map((t) => ({
      id: t.id, subject: t.subject, status: t.status, orderId: t.orderId,
      createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    })),
    reviews: reviews.map((r) => ({
      id: r.id, productId: r.productId,
      productNameBn: r.product?.titleBn ?? null, productNameEn: r.product?.titleEn ?? null,
      rating: r.rating, title: r.title, status: r.status,
      createdAt: r.createdAt.toISOString(),
    })),
    crossLinks,
    referral: {
      referralCode: customer.referralCode,
      referred: referrals.map((r) => {
        const referee = refereeById.get(r.refereeId);
        return {
          customerId: r.refereeId,
          name: referee?.name ?? "—",
          phoneMasked: referee ? maskPhone(referee.phone) : "—",
          status: r.status,
          referrerRewardPoints: r.referrerRewardPoints,
          createdAt: r.createdAt.toISOString(),
          qualifiedAt: r.qualifiedAt?.toISOString() ?? null,
        };
      }),
      earnedRewardPoints: referrals
        .filter((r) => r.status === "QUALIFIED" || r.status === "REWARDED")
        .reduce((sum, r) => sum + r.referrerRewardPoints, 0),
      pendingCount: referrals.filter((r) => r.status === "PENDING").length,
    },
    consent: {
      sms: customer.marketingConsentSms,
      email: customer.marketingConsentEmail,
      whatsapp: customer.marketingConsentWhatsapp,
      push: customer.marketingConsentPush,
      source: customer.consentSource,
      updatedAt: customer.consentUpdatedAt?.toISOString() ?? null,
    },
    pos: {
      saleCount: posAgg._count._all,
      totalPoisha: posAgg._sum.totalPoisha ?? 0,
      lastSaleAt: posAgg._max.createdAt?.toISOString() ?? null,
      recent: posRecent.map((p) => ({
        id: p.id, receiptNo: p.receiptNo, totalPoisha: p.totalPoisha,
        createdAt: p.createdAt.toISOString(),
      })),
    },
    canEditNotes: viewerPermissions.includes("customers.edit"),
  };
}
