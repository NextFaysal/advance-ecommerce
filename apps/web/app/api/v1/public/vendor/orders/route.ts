/**
 * Vendor orders / sub-orders (Phase 4 read, portal flag).
 * Own lines only: VendorSubOrder rows for this vendor, plus legacy
 * orders whose items carry this vendor's attribution but no
 * sub-order yet (grouped by order). Customer phone is MASKED —
 * a full customer number never leaves through the portal.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@/checkout/validation";
import { lineTotalPoisha, qtyNumber } from "@/lib/quantity";
import { availableVendorActions } from "@/vendors/fulfilment";
import { requireVendor } from "../_lib";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const vendorId = gate.vendorId;

  const subOrders = await prisma.vendorSubOrder.findMany({
    where: { vendorId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      order: {
        select: { id: true, orderNo: true, status: true, customerName: true, customerPhone: true, createdAt: true },
      },
      items: {
        select: { id: true, productName: true, sku: true, quantity: true, unitPricePoisha: true, discountPoisha: true },
      },
      commissionLine: {
        select: { status: true, commissionPoisha: true, vendorEarningPoisha: true, adjustmentPoisha: true, payableAt: true },
      },
    },
  });

  const legacyItems = await prisma.orderItem.findMany({
    where: { vendorId, subOrderId: null },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      order: {
        select: { id: true, orderNo: true, status: true, customerName: true, customerPhone: true, createdAt: true },
      },
    },
  });
  const legacyByOrder = new Map<string, typeof legacyItems>();
  for (const item of legacyItems) {
    const list = legacyByOrder.get(item.orderId) ?? [];
    list.push(item);
    legacyByOrder.set(item.orderId, list);
  }

  const orders = [
    ...subOrders.map((s) => ({
      kind: "subOrder" as const,
      id: s.id,
      subOrderNo: s.subOrderNo,
      orderId: s.orderId,
      orderNo: s.order.orderNo,
      status: s.status,
      orderStatus: s.order.status,
      createdAt: s.createdAt.toISOString(),
      customerName: s.order.customerName,
      customerPhoneMasked: maskPhone(s.order.customerPhone),
      lines: s.items.map((i) => ({
        productName: i.productName,
        sku: i.sku,
        quantity: qtyNumber(i.quantity),
        unitPricePoisha: i.unitPricePoisha,
        lineTotalPoisha: lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha,
      })),
      subtotalPoisha: s.subtotalPoisha,
      discountPoisha: s.discountPoisha,
      shippingPoisha: s.shippingPoisha,
      totalPoisha: s.totalPoisha,
      codCollectedPoisha: s.codCollectedPoisha,
      courier: s.courier,
      trackingId: s.trackingId,
      availableActions: availableVendorActions(s.status),
      commission: s.commissionLine
        ? {
            status: s.commissionLine.status,
            commissionPoisha: s.commissionLine.commissionPoisha,
            vendorEarningPoisha: s.commissionLine.vendorEarningPoisha,
            adjustmentPoisha: s.commissionLine.adjustmentPoisha,
            payableAt: s.commissionLine.payableAt?.toISOString() ?? null,
          }
        : null,
    })),
    ...[...legacyByOrder.values()].map((items) => {
      const first = items[0];
      const lines = items.map((i) => ({
        productName: i.productName,
        sku: i.sku,
        quantity: qtyNumber(i.quantity),
        unitPricePoisha: i.unitPricePoisha,
        lineTotalPoisha: lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha,
      }));
      return {
        kind: "order" as const,
        id: first.orderId,
        subOrderNo: null,
        orderId: first.orderId,
        orderNo: first.order.orderNo,
        status: first.order.status,
        orderStatus: first.order.status,
        createdAt: first.order.createdAt.toISOString(),
        customerName: first.order.customerName,
        customerPhoneMasked: maskPhone(first.order.customerPhone),
        lines,
        subtotalPoisha: lines.reduce((sum, l) => sum + l.lineTotalPoisha, 0),
        discountPoisha: items.reduce((sum, i) => sum + i.discountPoisha, 0),
        shippingPoisha: 0,
        totalPoisha: lines.reduce((sum, l) => sum + l.lineTotalPoisha, 0),
        codCollectedPoisha: 0,
        courier: null,
        trackingId: null,
        availableActions: [],
        commission: null,
      };
    }),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return NextResponse.json({ data: { orders }, meta: { persistence: "database" } });
}
