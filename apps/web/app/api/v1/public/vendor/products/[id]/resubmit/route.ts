/**
 * Resubmit a REJECTED / CHANGES_REQUESTED listing for review without
 * edits (edits go through PATCH, which resubmits by default).
 * Both flags (product write). Own listing only.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { ERR, requireVendor, serializeVendorProducts, vendorError } from "../../../_lib";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const row = await prisma.vendorProduct.findFirst({
    where: { id: params.id, vendorId: gate.vendorId, deletedAt: null },
  });
  if (!row) return ERR.notFound("পণ্যটি পাওয়া যায়নি।", "Product not found.");
  if (row.approval !== "REJECTED" && row.approval !== "CHANGES_REQUESTED") {
    return vendorError(
      "NOT_RESUBMITTABLE",
      "এই অবস্থায় পণ্যটি আবার জমা দেওয়া যায় না।",
      `A listing in ${row.approval} cannot be resubmitted.`,
      409,
    );
  }
  const updated = await prisma.vendorProduct.update({
    where: { id: row.id },
    data: { approval: "PENDING_REVIEW", rejectionReason: null, submittedAt: new Date() },
  });
  const [product] = await serializeVendorProducts([updated]);
  return NextResponse.json({ data: { product }, meta: { persistence: "database" } });
}
