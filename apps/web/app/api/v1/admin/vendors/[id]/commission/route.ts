import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAudit } from "@/lib/audit";
import { vendorStore } from "@/vendors/db-store";
import { requireVendorAdmin, vendorGuardError } from "../../guard";

// Per-line commission override (Phase 2). GET lists the vendor's
// commission lines; POST overrides one line's commission by bps or
// poisha through the money-core plan (db-store.applyCommissionOverride
// — PAID/VOID lines refuse, earning moves via adjustmentPoisha so
// summaries stay single-counted). Reason required; before/after
// audited as vendors.commission.line_override.

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const lines = await vendorStore.listCommissionLines(vendor.id);
  return NextResponse.json({
    data: { lines: [...lines].reverse() },
    meta: { persistence: "database" },
  });
}

const overrideSchema = z.object({
  lineId: z.string().min(1),
  newCommissionBps: z.number().int().min(0).max(10000).optional(),
  newCommissionPoisha: z.number().int().min(0).optional(),
  reason: z.string().trim().min(3).max(1000),
}).refine(
  (v) => v.newCommissionBps !== undefined || v.newCommissionPoisha !== undefined,
  { message: "Provide newCommissionBps or newCommissionPoisha." },
);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const parsed = overrideSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid commission override.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const line = await vendorStore.getCommissionLine(parsed.data.lineId);
  if (!line || line.vendorId !== vendor.id) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Commission line not found for this vendor." } },
      { status: 404 },
    );
  }
  const result = await vendorStore.applyCommissionOverride({
    line,
    newCommissionBps: parsed.data.newCommissionBps,
    newCommissionPoisha: parsed.data.newCommissionPoisha,
    actorId: guard.userId,
    reason: parsed.data.reason,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: "OVERRIDE_REJECTED", message: result.error } },
      { status: 422 },
    );
  }
  await writeAudit({
    actorId: guard.userId,
    action: "vendors.commission.line_override",
    entityType: "VendorCommissionLine",
    entityId: line.id ?? parsed.data.lineId,
    beforeJson: result.audit ? { ...result.audit.before } : null,
    afterJson: result.audit
      ? { ...result.audit.after, vendorId: vendor.id, orderId: line.orderId }
      : null,
    reason: parsed.data.reason,
  });
  const updated = await vendorStore.getCommissionLine(parsed.data.lineId);
  return NextResponse.json({
    data: { line: updated ?? null },
    meta: { persistence: "database" },
  });
}
