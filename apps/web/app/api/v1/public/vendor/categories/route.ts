/** Active categories for the vendor product form picker (portal read). */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { requireVendor } from "../_lib";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const categories = await prisma.category.findMany({
    where: { isActive: true, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { nameBn: "asc" }],
    select: { id: true, slug: true, nameBn: true, nameEn: true, parentId: true },
  });
  return NextResponse.json({ data: { categories }, meta: { persistence: "database" } });
}
