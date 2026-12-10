/**
 * Vendor returns visibility (Phase 4 read, portal flag): returns
 * touching THIS vendor's order lines only, with the clawback effect
 * (VendorRefund rows tied by returnId — amount charged back, or
 * null while no clawback has been recorded yet).
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { qtyNumber } from "@/lib/quantity";
import { requireVendor } from "../_lib";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const vendorId = gate.vendorId;

  const items = await prisma.returnItem.findMany({
    where: { orderItem: { vendorId } },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      orderItem: { select: { productName: true, sku: true, unitPricePoisha: true } },
      return: {
        select: {
          id: true, status: true, type: true, reason: true,
          decisionReason: true, createdAt: true, updatedAt: true,
          order: { select: { id: true, orderNo: true } },
        },
      },
    },
  });

  const returnIds = [...new Set(items.map((i) => i.return.id))];
  const clawbacks = returnIds.length
    ? await prisma.vendorRefund.findMany({
        where: { vendorId, returnId: { in: returnIds } },
        select: { returnId: true, amountPoisha: true, reason: true, createdAt: true },
      })
    : [];
  const clawbackByReturn = new Map<string, { amountPoisha: number; reason: string }>();
  for (const c of clawbacks) {
    if (!c.returnId) continue;
    const prev = clawbackByReturn.get(c.returnId);
    clawbackByReturn.set(c.returnId, {
      amountPoisha: (prev?.amountPoisha ?? 0) + c.amountPoisha,
      reason: c.reason,
    });
  }

  const byReturn = new Map<string, {
    id: string; orderId: string; orderNo: string; status: string;
    type: string; reason: string; decisionReason: string | null;
    createdAt: string; updatedAt: string;
    lines: { productName: string; sku: string; quantity: number; unitPricePoisha: number }[];
    clawbackPoisha: number | null; clawbackReason: string | null;
  }>();
  for (const item of items) {
    const r = item.return;
    let entry = byReturn.get(r.id);
    if (!entry) {
      const clawback = clawbackByReturn.get(r.id);
      entry = {
        id: r.id,
        orderId: r.order.id,
        orderNo: r.order.orderNo,
        status: r.status,
        type: r.type,
        reason: r.reason,
        decisionReason: r.decisionReason,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        lines: [],
        clawbackPoisha: clawback ? clawback.amountPoisha : null,
        clawbackReason: clawback ? clawback.reason : null,
      };
      byReturn.set(r.id, entry);
    }
    entry.lines.push({
      productName: item.orderItem.productName,
      sku: item.orderItem.sku,
      quantity: qtyNumber(item.quantity),
      unitPricePoisha: item.orderItem.unitPricePoisha,
    });
  }

  return NextResponse.json({
    data: { returns: [...byReturn.values()] },
    meta: { persistence: "database" },
  });
}
