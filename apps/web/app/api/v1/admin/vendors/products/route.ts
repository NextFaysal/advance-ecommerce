import { NextResponse } from "next/server";
import { z } from "zod";
import { validatePublishReady } from "@/vendors/lifecycle";
import { vendorStore } from "@/vendors/db-store";
import { requireVendorAdmin, vendorGuardError } from "../guard";
import { decideVendorProduct } from "../publish";

// Product review queue across all vendors (Phase 2).
// GET: every listing with shop name + publish-readiness (blockers /
//      warnings from the domain validator) — vendors.view.
// POST: staff decision { vendorProductId, to, reason? } —
//      vendors.manage; APPROVED also publishes to the catalog when
//      feasible (publish.ts), REJECTED/CHANGES_REQUESTED need a
//      reason and unpublish a live listing. Audited in publish.ts.

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const [products, vendors] = await Promise.all([
    vendorStore.listProducts(),
    vendorStore.listVendors(),
  ]);
  const shopOf = new Map(vendors.map((v) => [v.id, v.shopName]));
  const statusOf = new Map(vendors.map((v) => [v.id, v.status]));
  return NextResponse.json({
    data: {
      products: products.map((p) => {
        const ready = validatePublishReady(p);
        return {
          ...p,
          shopName: shopOf.get(p.vendorId) ?? p.vendorId,
          vendorStatus: statusOf.get(p.vendorId) ?? null,
          publishReady: ready.ok,
          publishIssues: ready.issues,
          publishWarnings: ready.warnings,
          published: p.approval === "APPROVED" && Boolean(p.productId),
        };
      }),
    },
    meta: { persistence: "database" },
  });
}

const decideSchema = z.object({
  vendorProductId: z.string().min(1),
  to: z.enum(["PENDING_REVIEW", "APPROVED", "REJECTED", "CHANGES_REQUESTED"]),
  reason: z.string().trim().max(1000).optional(),
});

export async function POST(req: Request) {
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const parsed = decideSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "vendorProductId + valid decision required.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const result = await decideVendorProduct({
    vendorProductId: parsed.data.vendorProductId,
    to: parsed.data.to,
    reason: parsed.data.reason,
    actorId: guard.userId,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status: result.status },
    );
  }
  return NextResponse.json({
    data: { product: result.product, publish: result.publish },
    meta: { persistence: "database" },
  });
}
