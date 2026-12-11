/**
 * BD-tools Phone Fraud Check — POST /api/v1/admin/bd/phone-fraud-check
 *
 * W1 HONESTY REWRITE. The previous implementation FABRICATED
 * Steadfast/Pathao/RedX/Paperfly delivered/cancelled counts from the
 * phone digits (hashSeed) and presented them as courier history. That
 * is deleted. Every number returned now comes from a named real
 * source, labelled as such:
 *
 *  - Steadfast / Pathao: the REAL successRate() adapters
 *    (src/integrations/steadfast.ts fraud_check, pathao.ts
 *    /user/success-rate), built only when the provider is enabled +
 *    credentialed in Settings (steadfast-resolver / pathao-resolver).
 *    Not configured -> { available:false, status:"not_configured" },
 *    provider error / no data -> unavailable. Never invented numbers,
 *    never the sandbox provider.
 *  - RedX / Paperfly: no verified per-phone history API exists, so
 *    they always return { available:false, status:"unverified_api" }
 *    with a bn/en reason — no numbers.
 *  - Own store: real Order + Shipment rows for this phone, labelled
 *    own-store (these parcels may also appear in a courier's external
 *    totals, so the two are never summed together).
 *
 * Risk suggestion derives ONLY from the real data above (blacklist /
 * Customer.blocked, available external totals, own-store completed
 * orders). With < 3 real completed parcels/orders it says
 * "insufficient data" instead of guessing.
 *
 * Masking (W1): the full phone is returned only to holders of
 * customers.view_full_phone, and that view is audit-logged before the
 * response (a failed audit downgrades to masked). Everyone else gets
 * phoneForViewer() output. Tool permission: orders.view OR
 * customers.view.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone, maskPhone } from "@/checkout/validation";
import { guardError, requireAdmin } from "@/reports/guard";
import { fraudListStore } from "@/fraud/lists";
import { hasPermission, phoneForViewer } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { getIntegrationConfigWithSecrets, getSetting } from "@/lib/settings";
import { buildConfiguredSteadfastProvider } from "@/integrations/steadfast-resolver";
import { buildConfiguredPathaoProvider } from "@/integrations/pathao-resolver";
import type { CourierSuccessRate } from "@/integrations/courier";

const requestSchema = z.object({
  phone: z.string().min(10).max(20),
});

/** External calls are bounded well under the adapters' 20s default so
 *  the panel never hangs on a slow courier API. */
const EXTERNAL_TIMEOUT_MS = 8_000;

export interface CourierSourceResult {
  courier: "steadfast" | "pathao" | "redx" | "paperfly";
  courierName: string;
  /** "external_api" = numbers came from that courier's real API.
   *  "unavailable" = no numbers exist in this entry, by design. */
  source: "external_api" | "unavailable";
  available: boolean;
  status: "ok" | "not_configured" | "unverified_api" | "provider_error" | "no_data";
  reasonBn?: string;
  reasonEn?: string;
  /** Present ONLY when available === true (real API counts). */
  delivered?: number;
  cancelled?: number;
  returned?: number;
  successRatePercent?: number | null;
}

export interface CourierPhoneHistory {
  /** Full number only with customers.view_full_phone (audited);
   *  otherwise the masked form. phoneMasked is always masked. */
  phone: string;
  phoneMasked: string;
  phoneIsFull: boolean;
  isBlacklisted: boolean;
  blacklistReason?: string;
  isCustomerBlocked: boolean;
  isWhitelisted: boolean;
  whitelistReason?: string;
  /** Totals over AVAILABLE external sources only; null rate when no
   *  external source returned real data. */
  totalParcels: number;
  totalDelivered: number;
  totalCancelled: number;
  totalReturned: number;
  successRatePercent: number | null;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN";
  suggestedAction:
    | "auto_confirm"
    | "call_verify"
    | "require_advance"
    | "block"
    | "insufficient_data";
  suggestedActionTextBn: string;
  suggestedActionTextEn: string;
  courierBreakdown: CourierSourceResult[];
  storeHistory: {
    /** Always labelled own-store in the UI — never merged with the
     *  external courier totals above. */
    source: "own_store";
    totalOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    returnedOrders: number;
    lifetimeValuePoisha: number;
    shipmentsByProvider: {
      provider: string;
      total: number;
      delivered: number;
      failedOrReturned: number;
    }[];
  };
}

const REASONS = {
  notConfigured: {
    bn: "এই কুরিয়ার সেটিংসে কনফিগার করা নেই — আসল তথ্য দেখতে Admin Settings-এ কুরিয়ারটি চালু করে ক্রেডেনশিয়াল দিন।",
    en: "This courier is not configured in Settings — enable it with credentials in Admin Settings to see real data.",
  },
  unverifiedApi: {
    bn: "এই কুরিয়ারের API যাচাই হয়নি — ফোনভিত্তিক ডেলিভারি ইতিহাস পাওয়া যায় না।",
    en: "This courier's API is not verified — per-phone delivery history is unavailable.",
  },
  providerError: {
    bn: "কুরিয়ারের API থেকে তথ্য আনা যায়নি — পরে আবার চেষ্টা করুন।",
    en: "Could not fetch data from the courier API — try again later.",
  },
  noData: {
    bn: "কুরিয়ার এই নম্বরের কোনো ডেলিভারি তথ্য ফেরত দেয়নি।",
    en: "The courier returned no delivery data for this number.",
  },
} as const;

function unavailable(
  courier: CourierSourceResult["courier"],
  courierName: string,
  status: Exclude<CourierSourceResult["status"], "ok">,
  reason: { bn: string; en: string },
): CourierSourceResult {
  return {
    courier,
    courierName,
    source: "unavailable",
    available: false,
    status,
    reasonBn: reason.bn,
    reasonEn: reason.en,
  };
}

async function externalResult(
  courier: "steadfast" | "pathao",
  courierName: string,
  build: () => Promise<{ successRate(phone: string): Promise<CourierSuccessRate> } | null>,
  phone: string,
): Promise<CourierSourceResult> {
  let provider: { successRate(phone: string): Promise<CourierSuccessRate> } | null;
  try {
    provider = await build();
  } catch {
    return unavailable(courier, courierName, "provider_error", REASONS.providerError);
  }
  if (provider === null) {
    return unavailable(courier, courierName, "not_configured", REASONS.notConfigured);
  }
  let rate: CourierSuccessRate;
  try {
    rate = await provider.successRate(phone);
  } catch {
    return unavailable(courier, courierName, "provider_error", REASONS.providerError);
  }
  // Pathao's adapter returns zeros + null rate on ANY failure (and
  // Steadfast returns a null rate for zero parcels): a null rate is
  // "no usable data", never presented as a real 0/0 history.
  if (rate.successRatePercent === null) {
    return unavailable(courier, courierName, "no_data", REASONS.noData);
  }
  return {
    courier,
    courierName,
    source: "external_api",
    available: true,
    status: "ok",
    delivered: rate.delivered,
    // Adapter contract: `failed` carries cancelled (+returned where the
    // provider conflates them — see steadfast.ts successRate).
    cancelled: rate.failed,
    returned: rate.returned,
    successRatePercent: Math.round(rate.successRatePercent),
  };
}

export async function POST(req: Request) {
  // Tool permission: orders.view OR customers.view (masking below is
  // governed separately by customers.view_full_phone).
  let guard = await requireAdmin("orders.view");
  if (!guard.ok && guard.status === 403) {
    guard = await requireAdmin("customers.view");
  }
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const raw = await req.json().catch(() => ({}));
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "সঠিক ফোন নম্বর প্রদান করুন।" } },
      { status: 400 },
    );
  }

  const normalized = normalizeBdPhone(parsed.data.phone);
  if (!normalized) {
    return NextResponse.json(
      { error: { code: "INVALID_PHONE", message: "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।" } },
      { status: 400 },
    );
  }

  // 1. Own-store history — real Order + Shipment rows only.
  const [localOrders, customer] = await Promise.all([
    prisma.order.findMany({
      where: {
        deletedAt: null,
        OR: [
          { customerPhone: normalized },
          { customerPhone: normalized.replace("+88", "") },
        ],
      },
      select: {
        id: true,
        status: true,
        totalPoisha: true,
        shipments: { select: { provider: true, status: true } },
      },
    }),
    prisma.customer.findFirst({
      where: { phone: normalized, deletedAt: null },
      select: { id: true, blocked: true, blacklistReason: true },
    }),
  ]);

  const storeDelivered = localOrders.filter((o) => o.status === "DELIVERED").length;
  const storeCancelled = localOrders.filter((o) => o.status === "CANCELLED").length;
  const storeReturned = localOrders.filter((o) => o.status === "RETURNED").length;
  const storeLtv = localOrders
    .filter((o) => o.status === "DELIVERED")
    .reduce((sum, o) => sum + o.totalPoisha, 0);
  const shipmentAgg = new Map<string, { provider: string; total: number; delivered: number; failedOrReturned: number }>();
  for (const order of localOrders) {
    for (const s of order.shipments) {
      const row = shipmentAgg.get(s.provider) ?? {
        provider: s.provider,
        total: 0,
        delivered: 0,
        failedOrReturned: 0,
      };
      row.total += 1;
      if (s.status === "DELIVERED") row.delivered += 1;
      if (s.status === "FAILED" || s.status === "RETURNED" || s.status === "RETURNING") {
        row.failedOrReturned += 1;
      }
      shipmentAgg.set(s.provider, row);
    }
  }

  // 2. Blacklist / whitelist / Customer.blocked (real DB state).
  const listSnapshot = await fraudListStore.snapshot();
  const blackHit = listSnapshot.blacklist.find((e) => e.kind === "phone" && e.value === normalized);
  const whiteHit = listSnapshot.whitelist.find((e) => e.kind === "phone" && e.value === normalized);
  const isCustomerBlocked = customer?.blocked === true;

  // 3. External courier history — real adapters or honest unavailable.
  const reader = {
    getSetting: (key: string) => getSetting(key),
    getProviderSecrets: (name: string) => getIntegrationConfigWithSecrets("courier", name),
  };
  const [steadfast, pathao] = await Promise.all([
    externalResult(
      "steadfast",
      "Steadfast Courier",
      () => buildConfiguredSteadfastProvider(reader, { timeoutMs: EXTERNAL_TIMEOUT_MS }),
      normalized,
    ),
    externalResult(
      "pathao",
      "Pathao Courier",
      () => buildConfiguredPathaoProvider(reader, { timeoutMs: EXTERNAL_TIMEOUT_MS }),
      normalized,
    ),
  ]);
  const breakdown: CourierSourceResult[] = [
    steadfast,
    pathao,
    unavailable("redx", "RedX Logistics", "unverified_api", REASONS.unverifiedApi),
    unavailable("paperfly", "Paperfly", "unverified_api", REASONS.unverifiedApi),
  ];

  const availableExternal = breakdown.filter((b) => b.available);
  const totalDelivered = availableExternal.reduce((sum, b) => sum + (b.delivered ?? 0), 0);
  const totalCancelled = availableExternal.reduce((sum, b) => sum + (b.cancelled ?? 0), 0);
  const totalReturned = availableExternal.reduce((sum, b) => sum + (b.returned ?? 0), 0);
  const totalParcels = totalDelivered + totalCancelled + totalReturned;
  const successRatePercent =
    totalParcels > 0 ? Math.round((totalDelivered / totalParcels) * 100) : null;

  // 4. Suggestion from REAL data only. External totals and own-store
  // completed orders are judged separately (never summed — the same
  // parcel can be in both); the worse-supported signal wins only when
  // it has >= 3 completed parcels/orders behind it.
  const ownCompleted = storeDelivered + storeCancelled + storeReturned;
  const ownRate = ownCompleted > 0 ? Math.round((storeDelivered / ownCompleted) * 100) : null;
  const judgedRates: number[] = [];
  if (totalParcels >= 3 && successRatePercent !== null) judgedRates.push(successRatePercent);
  if (ownCompleted >= 3 && ownRate !== null) judgedRates.push(ownRate);
  const worstRate = judgedRates.length > 0 ? Math.min(...judgedRates) : null;

  let riskLevel: CourierPhoneHistory["riskLevel"] = "UNKNOWN";
  let suggestedAction: CourierPhoneHistory["suggestedAction"] = "insufficient_data";
  let suggestedActionTextBn =
    "পর্যাপ্ত আসল তথ্য নেই — কুরিয়ার API বা নিজের দোকানের ইতিহাস থেকে সিদ্ধান্ত নেওয়া যাচ্ছে না। ফোনে যাচাই করে সিদ্ধান্ত নিন।";
  let suggestedActionTextEn =
    "Insufficient real data — neither courier APIs nor own-store history can support a decision. Verify by phone.";

  if (blackHit || isCustomerBlocked) {
    riskLevel = "HIGH";
    suggestedAction = "block";
    suggestedActionTextBn = "কালো তালিকাভুক্ত / ব্লক করা গ্রাহক — অর্ডার বাতিল বা ব্লক করুন।";
    suggestedActionTextEn = "Blacklisted / blocked customer — cancel or block the order.";
  } else if (worstRate !== null && worstRate < 55) {
    riskLevel = "HIGH";
    suggestedAction = "require_advance";
    suggestedActionTextBn =
      "উচ্চ ঝুঁকি (আসল ডেলিভারি ইতিহাস অনুযায়ী) — পার্সেল পাঠানোর আগে ডেলিভারি চার্জ অগ্রিম বিকাশ/নগদে গ্রহণ করুন।";
    suggestedActionTextEn =
      "High risk (per real delivery history) — collect the delivery charge in advance before dispatch.";
  } else if (worstRate !== null && worstRate < 80) {
    riskLevel = "MEDIUM";
    suggestedAction = "call_verify";
    suggestedActionTextBn =
      "মাঝারি ঝুঁকি (আসল ডেলিভারি ইতিহাস অনুযায়ী) — অর্ডার পাঠানোর আগে ফোনে কথা বলে ঠিকানা ও আগ্রহ নিশ্চিত করুন।";
    suggestedActionTextEn =
      "Medium risk (per real delivery history) — call to confirm address and intent before dispatch.";
  } else if (worstRate !== null) {
    riskLevel = "LOW";
    suggestedAction = "auto_confirm";
    suggestedActionTextBn =
      "আসল ডেলিভারি ইতিহাস ভালো — ক্যাশ অন ডেলিভারি (COD) সরাসরি কনফার্ম করতে পারেন।";
    suggestedActionTextEn =
      "Real delivery history is good — COD can be confirmed directly.";
  }

  // 5. Masking + audit: full phone only with the permission, audited
  // BEFORE it leaves; a failed audit write downgrades to masked.
  const canViewFullPhone = hasPermission(guard.permissions, "customers.view_full_phone");
  let phoneIsFull = false;
  if (canViewFullPhone) {
    const audit = await writeAudit({
      actorId: guard.userId,
      action: "customers.view_full_phone",
      entityType: "Customer",
      entityId: customer?.id ?? "phone-lookup",
      afterJson: { via: "bd_phone_fraud_check", phoneMasked: maskPhone(normalized) },
      reason: "BD-tools phone fraud check (full phone permission)",
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    }).catch(() => null);
    phoneIsFull = audit !== null;
  }

  const responseData: CourierPhoneHistory = {
    // phoneForViewer would return the full number for a permission
    // holder even when the audit write failed — mask explicitly then.
    phone: phoneIsFull
      ? normalized
      : (phoneForViewer(normalized, []) ?? maskPhone(normalized)),
    phoneMasked: maskPhone(normalized),
    phoneIsFull,
    isBlacklisted: !!blackHit,
    blacklistReason: blackHit?.reason,
    isCustomerBlocked,
    isWhitelisted: !!whiteHit,
    whitelistReason: whiteHit?.reason,
    totalParcels,
    totalDelivered,
    totalCancelled,
    totalReturned,
    successRatePercent,
    riskLevel,
    suggestedAction,
    suggestedActionTextBn,
    suggestedActionTextEn,
    courierBreakdown: breakdown,
    storeHistory: {
      source: "own_store",
      totalOrders: localOrders.length,
      deliveredOrders: storeDelivered,
      cancelledOrders: storeCancelled,
      returnedOrders: storeReturned,
      lifetimeValuePoisha: storeLtv,
      shipmentsByProvider: [...shipmentAgg.values()],
    },
  };

  return NextResponse.json({ data: responseData });
}
