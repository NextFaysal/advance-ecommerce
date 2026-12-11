/**
 * PATCH  /api/v1/public/account/addresses/[id] — edit one of the
 * logged-in customer's own addresses (CRM W7; previously add/delete
 * only). Same body as POST add; isDefault:true moves the default.
 * An id belonging to another customer returns the same 404 as a
 * non-existent id (no enumeration).
 * DELETE /api/v1/public/account/addresses/[id] — delete one of the
 * logged-in customer's own addresses. An id belonging to another
 * customer returns the same 404 as a non-existent id (no enumeration).
 * If the deleted address was the default, the oldest remaining address
 * becomes the default.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { bdAddressSchema } from "@/checkout/validation";
import { prisma } from "@advance-ecommerce/db";
import { listCustomerAddresses } from "@/customer-auth/auth";
import { errorResponse, methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const { id } = await params;

  const existing = await prisma.address.findFirst({
    where: { id, customerId: customer.id },
  });
  if (existing === null) {
    return errorResponse("NOT_FOUND", "ঠিকানাটি পাওয়া যায়নি।", 404);
  }

  await prisma.$transaction(async (tx) => {
    await tx.address.delete({ where: { id: existing.id } });
    if (existing.isDefault) {
      const next = await tx.address.findFirst({
        where: { customerId: customer.id },
        orderBy: { createdAt: "asc" },
      });
      if (next !== null) {
        await tx.address.update({ where: { id: next.id }, data: { isDefault: true } });
      }
    }
  });

  const addresses = await listCustomerAddresses(customer.id);
  return NextResponse.json({ data: { addresses }, meta: { db: "PRISMA" } });
}

const editAddressSchema = bdAddressSchema.extend({
  label: z.string().trim().max(50).nullable().optional(),
  isDefault: z.boolean().optional(),
});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const { id } = await params;

  const existing = await prisma.address.findFirst({
    where: { id, customerId: customer.id },
  });
  if (existing === null) {
    return errorResponse("NOT_FOUND", "ঠিকানাটি পাওয়া যায়নি।", 404);
  }
  const parsed = editAddressSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return errorResponse("VALIDATION_ERROR", "ঠিকানার তথ্য সঠিকভাবে দিন।", 400);
  }
  const input = parsed.data;

  await prisma.$transaction(async (tx) => {
    if (input.isDefault === true && !existing.isDefault) {
      await tx.address.updateMany({
        where: { customerId: customer.id, isDefault: true },
        data: { isDefault: false },
      });
    }
    await tx.address.update({
      where: { id: existing.id },
      data: {
        label: input.label === undefined ? existing.label : input.label,
        division: input.division,
        district: input.district,
        upazila: input.upazila,
        union: input.union ?? null,
        addressLine: input.addressLine,
        // isDefault:false on the current default is ignored — an
        // account with addresses always keeps exactly one default
        // (move it by setting another address default instead).
        isDefault: input.isDefault === true ? true : existing.isDefault,
      },
    });
  });

  const addresses = await listCustomerAddresses(customer.id);
  return NextResponse.json({ data: { addresses }, meta: { db: "PRISMA" } });
}

export function GET() {
  return methodNotAllowed();
}
