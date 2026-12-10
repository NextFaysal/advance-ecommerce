/**
 * One vendor sub-order / order detail (Phase 4 read). `id` may be a
 * VendorSubOrder id or a legacy Order id containing this vendor's
 * lines. Anything else — including another vendor's sub-order —
 * reads as NOT_FOUND. Customer phone masked; address district only
 * (full address stays with fulfilment staff).
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@/checkout/validation";
import { lineTotalPoisha, qtyNumber } from "@/lib/quantity";
import { getVendorSubOrderFulfilment } from "@/vendors/fulfilment";
import { ERR, requireVendor } from "../../_lib";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const vendorId = gate.vendorId;

  const subOrder = await prisma.vendorSubOrder.findFirst({
    where: { id: params.id, vendorId },
    include: {
      order: {
        select: {
          id: true, orderNo: true, status: true, customerName: true,
          customerPhone: true, district: true, division: true, createdAt: true,
        },
      },
      items: {
        select: { id: true, productName: true, sku: true, quantity: true, unitPricePoisha: true, discountPoisha: true },
      },
      commissionLine: true,
    },
  });
  if (subOrder) {
    // Phase 5: parcel shipments + timeline + available actions +
    // configured courier options (read; writes go to .../actions).
    const fulfilment = await getVendorSubOrderFulfilment(vendorId, subOrder.id).catch(
      () => null,
    );
    return NextResponse.json({
      data: {
        order: {
          kind: "subOrder",
          id: subOrder.id,
          subOrderNo: subOrder.subOrderNo,
          orderId: subOrder.orderId,
          orderNo: subOrder.order.orderNo,
          status: subOrder.status,
          orderStatus: subOrder.order.status,
          createdAt: subOrder.createdAt.toISOString(),
          customerName: subOrder.order.customerName,
          customerPhoneMasked: maskPhone(subOrder.order.customerPhone),
          district: subOrder.order.district,
          division: subOrder.order.division,
          lines: subOrder.items.map((i) => ({
            productName: i.productName, sku: i.sku, quantity: qtyNumber(i.quantity),
            unitPricePoisha: i.unitPricePoisha,
            lineTotalPoisha: lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha,
          })),
          subtotalPoisha: subOrder.subtotalPoisha,
          discountPoisha: subOrder.discountPoisha,
          shippingPoisha: subOrder.shippingPoisha,
          totalPoisha: subOrder.totalPoisha,
          codCollectedPoisha: subOrder.codCollectedPoisha,
          courier: subOrder.courier,
          trackingId: subOrder.trackingId,
          packedAt: subOrder.packedAt?.toISOString() ?? null,
          shippedAt: subOrder.shippedAt?.toISOString() ?? null,
          deliveredAt: subOrder.deliveredAt?.toISOString() ?? null,
          cancelledAt: subOrder.cancelledAt?.toISOString() ?? null,
          commission: subOrder.commissionLine
            ? {
                status: subOrder.commissionLine.status,
                grossPoisha: subOrder.commissionLine.grossPoisha,
                commissionBps: subOrder.commissionLine.commissionBps,
                commissionPoisha: subOrder.commissionLine.commissionPoisha,
                vendorEarningPoisha: subOrder.commissionLine.vendorEarningPoisha,
                adjustmentPoisha: subOrder.commissionLine.adjustmentPoisha,
                payableAt: subOrder.commissionLine.payableAt?.toISOString() ?? null,
              }
            : null,
          fulfilment,
        },
      },
      meta: { persistence: "database" },
    });
  }

  const items = await prisma.orderItem.findMany({
    where: { orderId: params.id, vendorId },
    include: {
      order: {
        select: {
          id: true, orderNo: true, status: true, customerName: true,
          customerPhone: true, district: true, division: true, createdAt: true,
        },
      },
    },
  });
  if (items.length === 0) return ERR.notFound("অর্ডারটি পাওয়া যায়নি।", "Order not found.");
  const order = items[0].order;
  const lines = items.map((i) => ({
    productName: i.productName, sku: i.sku, quantity: qtyNumber(i.quantity),
    unitPricePoisha: i.unitPricePoisha,
    lineTotalPoisha: lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha,
  }));
  const commissionLine = await prisma.vendorCommissionLine.findFirst({
    where: { orderId: order.id, vendorId },
  });
  return NextResponse.json({
    data: {
      order: {
        kind: "order",
        id: order.id,
        subOrderNo: null,
        orderId: order.id,
        orderNo: order.orderNo,
        status: order.status,
        orderStatus: order.status,
        createdAt: order.createdAt.toISOString(),
        customerName: order.customerName,
        customerPhoneMasked: maskPhone(order.customerPhone),
        district: order.district,
        division: order.division,
        lines,
        subtotalPoisha: lines.reduce((s, l) => s + l.lineTotalPoisha, 0),
        discountPoisha: items.reduce((s, i) => s + i.discountPoisha, 0),
        shippingPoisha: 0,
        totalPoisha: lines.reduce((s, l) => s + l.lineTotalPoisha, 0),
        codCollectedPoisha: 0,
        courier: null,
        trackingId: null,
        packedAt: null, shippedAt: null, deliveredAt: null, cancelledAt: null,
        commission: commissionLine
          ? {
              status: commissionLine.status,
              grossPoisha: commissionLine.grossPoisha,
              commissionBps: commissionLine.commissionBps,
              commissionPoisha: commissionLine.commissionPoisha,
              vendorEarningPoisha: commissionLine.vendorEarningPoisha,
              adjustmentPoisha: commissionLine.adjustmentPoisha,
              payableAt: commissionLine.payableAt?.toISOString() ?? null,
            }
          : null,
      },
    },
    meta: { persistence: "database" },
  });
}
