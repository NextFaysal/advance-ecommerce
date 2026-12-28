/**
 * Prisma-backed vendor store. Server-only.
 *
 * Phase 1 money core: commission lines are exactly-once per
 * sub-order (unique subOrderId) with legacy fallback per
 * (orderId, vendorId) (unique); refunds are exactly-once per
 * sourceKey (unique) when supplied; suspend/reject bumps
 * Vendor.sessionVersion so portal tokens die and reactivation does
 * not revive them; clawback/override/release persistence applies the
 * pure money-core plans.
 *
 * SCHEMA-TRANSITION NOTE: the Phase 1 columns (Vendor profile/KYC/
 * sessionVersion, VendorCommissionLine subOrderId/status/basePoisha/
 * adjustmentPoisha/codCollectedPoisha/payableAt/releasedAt/
 * payoutRequestId, VendorRefund returnId/commissionLineId/sourceKey,
 * VendorProduct rich fields) are written/read through structural
 * casts so this file compiles against both the pre- and
 * post-migration Prisma client. New fields are only SENT when the
 * caller supplies them, so legacy paths behave byte-identically
 * until the migration + client regeneration land; after that the
 * same code persists them. Status mapping: domain VOID <-> stored
 * "VOIDED", domain ADJUSTED <-> stored PAYABLE + adjustmentPoisha≠0.
 */
import { prisma } from "@advance-ecommerce/db";
import type { VendorStore } from "./store";
import type {
  CommissionLine, Vendor, VendorCommissionStatus, VendorProduct,
  VendorProductApproval, VendorRefund, VendorStatus,
} from "./types";
import {
  computeClawback, matureCommissionLines, overrideCommission,
  type ClawbackResult, type CommissionOverrideResult,
} from "./money-core";
import { planVendorStatusChange, type VendorStatusChange } from "./lifecycle";
import {
  assertVendorPhoneAvailable, pullVendorCatalog, restoreVendorCatalog,
  type VendorPublishClient,
} from "./publish";
import type { MarketplaceConfigInput, MarketplaceProgrammeConfig } from "./policy";

/* Structural row access for Phase 1 columns (see header). */
type AnyRow = Record<string, unknown>;
const asRow = (row: object): AnyRow => row as AnyRow;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const iso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null;

/** Delegate that accepts Phase 1 fields before client regeneration. */
interface LooseDelegate {
  create(args: { data: AnyRow }): Promise<AnyRow>;
  update(args: { where: AnyRow; data: AnyRow }): Promise<AnyRow>;
  upsert(args: { where: AnyRow; create: AnyRow; update: AnyRow }): Promise<AnyRow>;
  findFirst(args: { where: AnyRow }): Promise<AnyRow | null>;
  findMany(args?: AnyRow): Promise<AnyRow[]>;
}
const loose = (delegate: unknown): LooseDelegate => delegate as LooseDelegate;

/** Drop undefined entries so legacy writes never send new columns. */
function compact(data: AnyRow): AnyRow {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
}

const VENDOR_STATUSES: readonly VendorStatus[] = ["PENDING", "ACTIVE", "SUSPENDED", "REJECTED"];

function rowToVendor(row: AnyRow): Vendor {
  return {
    id: row.id as string,
    shopName: row.name as string,
    ownerName: str(row.ownerName) ?? "",
    phone: row.phone as string,
    status: VENDOR_STATUSES.includes(row.status as VendorStatus)
      ? (row.status as VendorStatus) : "PENDING",
    commissionBps: row.commissionBps as number,
    createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
    slug: str(row.slug),
    logoUrl: str(row.logoUrl),
    descriptionBn: str(row.descriptionBn),
    descriptionEn: str(row.descriptionEn),
    addressLine: str(row.addressLine),
    district: str(row.district),
    division: str(row.division),
    kycStatus: str(row.kycStatus),
    kycVerifiedAt: iso(row.kycVerifiedAt),
    suspendedAt: iso(row.suspendedAt),
    sessionVersion: num(row.sessionVersion) ?? 0,
    payoutMethod: str(row.payoutMethod),
    payoutAccountNote: str(row.payoutAccountNote),
  };
}

const VENDOR_PRODUCT_APPROVALS: readonly VendorProductApproval[] = [
  "PENDING_REVIEW", "APPROVED", "REJECTED", "CHANGES_REQUESTED",
];

function rowToVendorProduct(row: AnyRow): VendorProduct {
  return {
    id: row.id as string,
    vendorId: row.vendorId as string,
    productName: row.productName as string,
    sku: row.sku as string,
    pricePoisha: row.pricePoisha as number,
    approval: VENDOR_PRODUCT_APPROVALS.includes(row.approval as VendorProductApproval)
      ? (row.approval as VendorProductApproval) : "PENDING_REVIEW",
    ...(str(row.rejectionReason) ? { rejectionReason: str(row.rejectionReason) as string } : {}),
    ...(str(row.productId) ? { productId: str(row.productId) as string } : {}),
    ...(str(row.variantId) ? { variantId: str(row.variantId) as string } : {}),
    // Brand lives in attributes JSON; key absent = never set (undefined),
    // explicit null/"" = no brand. See VendorProduct.brandName.
    // (productData never writes attributes, so replaceProduct cannot
    // clobber brandName/nameBn/nameEn.)
    ...(row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes)
      && "brandName" in (row.attributes as AnyRow)
      ? {
          brandName:
            typeof (row.attributes as AnyRow).brandName === "string"
            && ((row.attributes as AnyRow).brandName as string).trim()
              ? ((row.attributes as AnyRow).brandName as string)
              : null,
        }
      : {}),
    descriptionBn: str(row.descriptionBn),
    descriptionEn: str(row.descriptionEn),
    categoryId: str(row.categoryId),
    imageUrls: Array.isArray(row.imageUrls) ? (row.imageUrls as string[]) : [],
    stock: num(row.stock) ?? 0,
    compareAtPoisha: num(row.compareAtPoisha) ?? null,
    weightGrams: num(row.weightGrams) ?? null,
    submittedAt: iso(row.submittedAt),
    // Phase 4 columns (absent pre-migration -> inherit / unstamped).
    // commissionBps only when set, so a read-modify-write through
    // replaceProduct never sends the new column pre-migration.
    ...(num(row.commissionBps) !== undefined
      ? { commissionBps: num(row.commissionBps) as number } : {}),
    publishedAt: iso(row.publishedAt),
    catalogSuspendedAt: iso(row.catalogSuspendedAt),
  };
}

function productData(p: VendorProduct): AnyRow {
  return compact({
    vendorId: p.vendorId,
    productId: p.productId ?? null,
    variantId: p.variantId ?? null,
    productName: p.productName,
    sku: p.sku,
    pricePoisha: p.pricePoisha,
    approval: p.approval,
    rejectionReason: p.rejectionReason ?? null,
    descriptionBn: p.descriptionBn,
    descriptionEn: p.descriptionEn,
    categoryId: p.categoryId,
    imageUrls: p.imageUrls,
    stock: p.stock,
    compareAtPoisha: p.compareAtPoisha,
    weightGrams: p.weightGrams,
    submittedAt: p.submittedAt ? new Date(p.submittedAt) : undefined,
    // Phase 4: only sent when the caller supplies it (undefined =
    // leave column alone, so pre-migration writes stay valid; null
    // explicitly clears the override back to vendor-inherited).
    commissionBps: p.commissionBps,
  });
}

/* Commission status mapping (domain <-> stored spelling). */
export function storedCommissionStatus(status: VendorCommissionStatus): string {
  if (status === "VOID") return "VOIDED";
  if (status === "ADJUSTED") return "PAYABLE";
  return status;
}

export function domainCommissionStatus(row: AnyRow): VendorCommissionStatus {
  const raw = str(row.status);
  if (raw === "VOIDED" || raw === "VOID") return "VOID";
  if (raw === "PENDING" || raw === "PAID") return raw;
  if (raw === "ADJUSTED") return "ADJUSTED";
  // PAYABLE (or absent/legacy): non-zero adjustment reads as ADJUSTED.
  return (num(row.adjustmentPoisha) ?? 0) !== 0 ? "ADJUSTED" : "PAYABLE";
}

function rowToCommissionLine(row: AnyRow): CommissionLine {
  const base = num(row.basePoisha);
  return {
    id: row.id as string,
    orderId: row.orderId as string,
    vendorId: row.vendorId as string,
    subOrderId: str(row.subOrderId),
    grossPoisha: row.grossPoisha as number,
    // basePoisha 0 on an un-backfilled legacy row means "was gross".
    basePoisha: base && base > 0 ? base : (row.grossPoisha as number),
    commissionBps: row.commissionBps as number,
    commissionPoisha: row.commissionPoisha as number,
    vendorEarningPoisha: row.vendorEarningPoisha as number,
    status: domainCommissionStatus(row),
    adjustmentPoisha: num(row.adjustmentPoisha) ?? 0,
    codCollectedPoisha: num(row.codCollectedPoisha) ?? 0,
    payableAt: iso(row.payableAt),
    releasedAt: iso(row.releasedAt),
    payoutRequestId: str(row.payoutRequestId),
    createdAt: iso(row.createdAt) ?? undefined,
  };
}

function rowToVendorRefund(row: AnyRow): VendorRefund {
  return {
    id: row.id as string,
    vendorId: row.vendorId as string,
    orderId: str(row.orderId),
    amountPoisha: row.amountPoisha as number,
    reason: row.reason as string,
    createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
    returnId: str(row.returnId),
    commissionLineId: str(row.commissionLineId),
    sourceKey: str(row.sourceKey),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null
    && (err as { code?: string }).code === "P2002";
}

export class PrismaVendorStore implements VendorStore {
  async listVendors(): Promise<Vendor[]> {
    const rows = await prisma.vendor.findMany({
      where: { deletedAt: null }, orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => rowToVendor(asRow(r)));
  }

  async getVendor(id: string): Promise<Vendor | undefined> {
    const row = await prisma.vendor.findFirst({ where: { id, deletedAt: null } });
    return row ? rowToVendor(asRow(row)) : undefined;
  }

  async addVendor(v: Vendor): Promise<Vendor> {
    // Phase 4 phone identity: normalize + refuse a number another
    // live vendor holds (portal login would be ambiguous). Throws
    // VendorPhoneConflictError; the partial unique index backstops
    // races where the migration could create it.
    const phone = await assertVendorPhoneAvailable(v.phone, {
      excludeVendorId: v.id || undefined,
    });
    const row = await loose(prisma.vendor).create({
      data: compact({
        ...(v.id ? { id: v.id } : {}),
        name: v.shopName,
        ownerName: v.ownerName ? v.ownerName : null,
        phone,
        commissionBps: v.commissionBps,
        status: v.status,
        slug: v.slug, logoUrl: v.logoUrl,
        descriptionBn: v.descriptionBn, descriptionEn: v.descriptionEn,
        addressLine: v.addressLine, district: v.district, division: v.division,
        kycStatus: v.kycStatus,
        payoutMethod: v.payoutMethod, payoutAccountNote: v.payoutAccountNote,
      }),
    });
    return rowToVendor(row);
  }

  /**
   * Set vendor status with revocation semantics: SUSPENDED/REJECTED
   * stamps suspendedAt and bumps sessionVersion (portal tokens die;
   * reactivation does not reset the version, so old tokens stay
   * dead). Returns the lifecycle plan for audit; routes should
   * pre-validate with planVendorStatusChange and surface !ok as 4xx
   * (this store still applies the write for legacy callers, but the
   * revocation fields are always applied).
   */
  async setVendorStatus(
    id: string,
    status: Vendor["status"],
    opts: {
      actorId?: string; reason?: string; kycStatus?: string | null;
      config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
    } = {},
  ): Promise<VendorStatusChange> {
    const current = await this.getVendor(id);
    const plan = planVendorStatusChange({
      vendor: current ?? { id, status: "PENDING", sessionVersion: 0 },
      to: status, actorId: opts.actorId ?? "system",
      reason: opts.reason, kycStatus: opts.kycStatus, config: opts.config,
    });
    const revoke = status === "SUSPENDED" || status === "REJECTED";
    const statusData = compact({
      status,
      suspendedAt: status === "SUSPENDED" ? new Date() : null,
      sessionVersion: revoke
        ? (plan.update?.sessionVersion ?? ((current?.sessionVersion ?? 0) + 1))
        : undefined,
    });
    // Phase 4 catalog sync (publish.ts): SUSPENDED/REJECTED pulls
    // approved listings' catalog products to DRAFT (suspension
    // stamps restore intent); SUSPENDED -> ACTIVE restores only
    // stamped listings. Same transaction as the status write, so a
    // suspended vendor never keeps selling and a failed pull never
    // leaves a half-applied status.
    const catalogSync = async (client: VendorPublishClient): Promise<void> => {
      if (status === "SUSPENDED" || status === "REJECTED") {
        await pullVendorCatalog(id, { reason: status, client });
      } else if (status === "ACTIVE" && current?.status === "SUSPENDED") {
        await restoreVendorCatalog(id, { client });
      }
    };
    try {
      await prisma.$transaction(async (tx) => {
        const client = tx as unknown as VendorPublishClient;
        await loose(client.vendor).update({ where: { id }, data: statusData });
        await catalogSync(client);
      });
    } catch (err) {
      // Pre-migration client/DB: fall back to the legacy write so
      // suspension still lands (status re-check in portal-auth then
      // carries revocation until the column exists). The catalog
      // pull still runs — only its restore stamp degrades.
      const text = String(err);
      if (
        text.includes("sessionVersion") || text.includes("suspendedAt")
        || text.includes("catalogSuspendedAt") || text.includes("publishedAt")
      ) {
        await prisma.vendor.update({ where: { id }, data: { status } });
        await catalogSync(prisma as unknown as VendorPublishClient);
        return plan;
      }
      throw err;
    }
    return plan;
  }

  /** Full replace used by staff tooling; routes prefer setVendorStatus. */
  async replaceVendor(v: Vendor): Promise<void> {
    const phone = await assertVendorPhoneAvailable(v.phone, {
      excludeVendorId: v.id,
    });
    await loose(prisma.vendor).update({
      where: { id: v.id },
      data: compact({
        name: v.shopName,
        ownerName: v.ownerName ? v.ownerName : null,
        phone,
        commissionBps: v.commissionBps,
        status: v.status,
        slug: v.slug, logoUrl: v.logoUrl,
        descriptionBn: v.descriptionBn, descriptionEn: v.descriptionEn,
        addressLine: v.addressLine, district: v.district, division: v.division,
        payoutMethod: v.payoutMethod, payoutAccountNote: v.payoutAccountNote,
      }),
    });
  }

  /* ---------------- Vendor products ------------------------------ */

  /**
   * Phase 4 stock truth: once a listing is linked, order-create
   * decrements the variant, so reads derive stock from the variant
   * and never show the listing row's stale count (this also stops
   * admin re-approve from resetting variant stock to a stale
   * listing value). Price stays the listing's — that is the
   * vendor's intended price; the selling price derivation lives in
   * publish.deriveListingStockPrice for views that want it.
   */
  private async withDerivedStock(products: VendorProduct[]): Promise<VendorProduct[]> {
    const variantIds = [...new Set(
      products.map((p) => p.variantId).filter((v): v is string => Boolean(v)),
    )];
    if (variantIds.length === 0) return products;
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: { id: true, stock: true },
    });
    const stockByVariant = new Map(variants.map((v) => [v.id, v.stock]));
    return products.map((p) => (
      p.variantId && stockByVariant.has(p.variantId)
        ? { ...p, stock: stockByVariant.get(p.variantId) as number }
        : p
    ));
  }

  async listProducts(vendorId?: string): Promise<VendorProduct[]> {
    const rows = await prisma.vendorProduct.findMany({
      where: { deletedAt: null, ...(vendorId ? { vendorId } : {}) },
      orderBy: { createdAt: "asc" },
    });
    return this.withDerivedStock(rows.map((r) => rowToVendorProduct(asRow(r))));
  }

  async getProduct(id: string): Promise<VendorProduct | undefined> {
    const row = await prisma.vendorProduct.findFirst({ where: { id, deletedAt: null } });
    if (!row) return undefined;
    const [product] = await this.withDerivedStock([rowToVendorProduct(asRow(row))]);
    return product;
  }

  async addProduct(p: VendorProduct): Promise<VendorProduct> {
    const row = await loose(prisma.vendorProduct).create({
      data: { ...(p.id ? { id: p.id } : {}), ...productData(p) },
    });
    return rowToVendorProduct(row);
  }

  async replaceProduct(p: VendorProduct): Promise<void> {
    const data = productData(p);
    await loose(prisma.vendorProduct).upsert({
      where: { id: p.id }, create: { id: p.id, ...data }, update: data,
    });
  }

  /* ---------------- Commission lines ----------------------------- */

  async listCommissionLines(vendorId: string): Promise<CommissionLine[]> {
    const rows = await prisma.vendorCommissionLine.findMany({
      where: { vendorId }, orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => rowToCommissionLine(asRow(r)));
  }

  async getCommissionLine(id: string): Promise<CommissionLine | undefined> {
    const row = await loose(prisma.vendorCommissionLine).findFirst({ where: { id } });
    return row ? rowToCommissionLine(row) : undefined;
  }

  /**
   * Append a commission line, exactly-once: by subOrderId when the
   * line carries one, else legacy (orderId, vendorId). A replay
   * returns the stored line unchanged. Unique constraints are the
   * race backstop (P2002 -> re-read).
   */
  async addCommissionLine(line: CommissionLine): Promise<CommissionLine> {
    const existing = line.subOrderId
      ? await loose(prisma.vendorCommissionLine).findFirst({ where: { subOrderId: line.subOrderId } })
      : await prisma.vendorCommissionLine.findUnique({
          where: { orderId_vendorId: { orderId: line.orderId, vendorId: line.vendorId } },
        }).then((r) => (r ? asRow(r) : null));
    if (existing) return rowToCommissionLine(existing);
    try {
      const row = await loose(prisma.vendorCommissionLine).create({
        data: compact({
          orderId: line.orderId,
          vendorId: line.vendorId,
          grossPoisha: line.grossPoisha,
          commissionBps: line.commissionBps,
          commissionPoisha: line.commissionPoisha,
          vendorEarningPoisha: line.vendorEarningPoisha,
          subOrderId: line.subOrderId ?? undefined,
          status: line.status ? storedCommissionStatus(line.status) : undefined,
          basePoisha: line.basePoisha,
          adjustmentPoisha: line.adjustmentPoisha,
          codCollectedPoisha: line.codCollectedPoisha,
          payableAt: line.payableAt ? new Date(line.payableAt) : undefined,
          releasedAt: line.releasedAt ? new Date(line.releasedAt) : undefined,
          payoutRequestId: line.payoutRequestId ?? undefined,
        }),
      });
      return rowToCommissionLine(row);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const winner = line.subOrderId
        ? await loose(prisma.vendorCommissionLine).findFirst({ where: { subOrderId: line.subOrderId } })
        : await prisma.vendorCommissionLine.findUnique({
            where: { orderId_vendorId: { orderId: line.orderId, vendorId: line.vendorId } },
          }).then((r) => (r ? asRow(r) : null));
      if (winner) return rowToCommissionLine(winner);
      throw err;
    }
  }

  /** Persist a line status/adjustment update (maturation, clawback,
   *  override, payout settlement). No-op fields are not sent. */
  async updateCommissionLine(
    id: string,
    update: {
      status?: VendorCommissionStatus;
      adjustmentPoisha?: number;
      commissionBps?: number;
      commissionPoisha?: number;
      codCollectedPoisha?: number;
      payableAt?: string | null;
      releasedAt?: string | null;
      payoutRequestId?: string | null;
    },
  ): Promise<CommissionLine> {
    const row = await loose(prisma.vendorCommissionLine).update({
      where: { id },
      data: compact({
        status: update.status ? storedCommissionStatus(update.status) : undefined,
        adjustmentPoisha: update.adjustmentPoisha,
        commissionBps: update.commissionBps,
        commissionPoisha: update.commissionPoisha,
        codCollectedPoisha: update.codCollectedPoisha,
        payableAt: update.payableAt === undefined ? undefined
          : update.payableAt ? new Date(update.payableAt) : null,
        releasedAt: update.releasedAt === undefined ? undefined
          : update.releasedAt ? new Date(update.releasedAt) : null,
        payoutRequestId: update.payoutRequestId,
      }),
    });
    return rowToCommissionLine(row);
  }

  /**
   * Mature PENDING lines whose payableAt (and COD basis) is satisfied.
   * Integration: call from a cron/job or lazily before payout reads.
   * Returns how many lines flipped to PAYABLE.
   */
  async releaseMaturedCommissionLines(input: {
    vendorId?: string;
    config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
    nowIso?: string;
  } = {}): Promise<number> {
    const rows = await loose(prisma.vendorCommissionLine).findMany({
      where: {
        status: "PENDING",
        ...(input.vendorId ? { vendorId: input.vendorId } : {}),
      },
    }).catch(() => [] as AnyRow[]); // pre-migration: no status column
    const lines = rows.map(rowToCommissionLine);
    const matured = matureCommissionLines(lines, { config: input.config, nowIso: input.nowIso });
    for (const { line, to } of matured) {
      if (line.id) await this.updateCommissionLine(line.id, { status: to });
    }
    return matured.length;
  }

  /**
   * Apply a return/refund clawback end-to-end: compute the prorated
   * plan, persist the VendorRefund (exactly-once by sourceKey) and,
   * for unpaid lines, the line adjustment/VOID. Replay-safe: an
   * existing sourceKey returns the prior result without re-applying.
   */
  async applyClawback(input: {
    line: CommissionLine;
    returnedBasePoisha?: number;
    returnId?: string | null;
    reason: string;
  }): Promise<{ result: ClawbackResult; refund: VendorRefund; replayed: boolean }> {
    const result = computeClawback(input);
    const existing = await loose(prisma.vendorRefund)
      .findFirst({ where: { sourceKey: result.refund.sourceKey } })
      .catch(() => null);
    if (existing) return { result, refund: rowToVendorRefund(existing), replayed: true };
    const refund = await this.addRefund(result.refund);
    if (refund.replayed) return { result, refund, replayed: true };
    if (result.lineUpdate && input.line.id) {
      await this.updateCommissionLine(input.line.id, result.lineUpdate);
    }
    return { result, refund, replayed: false };
  }

  /** Apply a commission override; returns the audit-ready result for
   *  the coordinator/admin route to write to the audit log. */
  async applyCommissionOverride(input: {
    line: CommissionLine;
    newCommissionBps?: number;
    newCommissionPoisha?: number;
    actorId: string;
    reason: string;
  }): Promise<CommissionOverrideResult> {
    const result = overrideCommission(input);
    if (result.ok && result.lineUpdate && input.line.id) {
      await this.updateCommissionLine(input.line.id, result.lineUpdate);
    }
    return result;
  }

  /* ---------------- Vendor refunds ------------------------------- */

  async listRefunds(vendorId: string): Promise<VendorRefund[]> {
    const rows = await prisma.vendorRefund.findMany({
      where: { vendorId }, orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => rowToVendorRefund(asRow(r)));
  }

  /**
   * Append a refund chargeback. Exactly-once when sourceKey is
   * supplied (unique column; replay returns the stored row). Legacy
   * callers without sourceKey keep the old append behaviour.
   */
  async addRefund(input: {
    vendorId: string;
    orderId?: string | null;
    amountPoisha: number;
    reason: string;
    returnId?: string | null;
    commissionLineId?: string | null;
    sourceKey?: string | null;
  }): Promise<VendorRefund & { replayed: boolean }> {
    if (input.sourceKey) {
      const existing = await loose(prisma.vendorRefund)
        .findFirst({ where: { sourceKey: input.sourceKey } }).catch(() => null);
      if (existing) return { ...rowToVendorRefund(existing), replayed: true };
    }
    try {
      const row = await loose(prisma.vendorRefund).create({
        data: compact({
          vendorId: input.vendorId,
          orderId: input.orderId ?? null,
          amountPoisha: input.amountPoisha,
          reason: input.reason,
          returnId: input.returnId ?? undefined,
          commissionLineId: input.commissionLineId ?? undefined,
          sourceKey: input.sourceKey ?? undefined,
        }),
      });
      return { ...rowToVendorRefund(row), replayed: false };
    } catch (err) {
      if (isUniqueViolation(err) && input.sourceKey) {
        const winner = await loose(prisma.vendorRefund)
          .findFirst({ where: { sourceKey: input.sourceKey } });
        if (winner) return { ...rowToVendorRefund(winner), replayed: true };
      }
      throw err;
    }
  }

  /** Total refunds charged back to the vendor, poisha (legacy input;
   *  prefer summarizeVendorMoney over refund rows — adjustment-mode
   *  clawbacks must not be subtracted twice). */
  async refundsPoisha(vendorId: string): Promise<number> {
    const agg = await prisma.vendorRefund.aggregate({
      where: { vendorId }, _sum: { amountPoisha: true },
    });
    return agg._sum.amountPoisha ?? 0;
  }
}

export { rowToCommissionLine, rowToVendor, rowToVendorProduct, rowToVendorRefund };

/** Shared Prisma instance used by the vendor API route store. */
export const vendorStore: PrismaVendorStore = new PrismaVendorStore();
