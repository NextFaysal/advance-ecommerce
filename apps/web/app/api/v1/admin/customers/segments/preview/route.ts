/**
 * Segment preview — POST /api/v1/admin/customers/segments/preview
 * (CRM W4). Body: { rules, limit?, segmentId? }. Returns the real
 * count, a masked sample and per-channel consented/reachable counts
 * WITHOUT saving a segment. When segmentId names a saved segment,
 * the preview refreshes its cachedCount/cachedAt.
 * customers.view — preview is a read (phones stay masked regardless
 * of view_full_phone).
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { previewSegment, validateRules } from "@/customers/segments";
import { requireSegmentPermission, segmentErr } from "@/customers/segment-http";

export async function POST(req: Request) {
  const auth = await requireSegmentPermission("customers.view");
  if (!auth.ok) return auth.response;
  const body: unknown = await req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return segmentErr("VALIDATION_ERROR", "Body must be { rules, limit?, segmentId? }.", 400);
  }
  const raw = body as Record<string, unknown>;
  const validated = validateRules(raw.rules);
  if (!validated.ok) {
    return segmentErr("VALIDATION_ERROR", "Segment rules invalid.", 400, validated.errors);
  }
  const limit =
    typeof raw.limit === "number" && Number.isFinite(raw.limit) ? raw.limit : 10;
  const preview = await previewSegment(validated.rules, limit);
  if (typeof raw.segmentId === "string" && raw.segmentId !== "") {
    await prisma.customerSegment
      .update({
        where: { id: raw.segmentId },
        data: { cachedCount: preview.count, cachedAt: new Date() },
      })
      .catch(() => undefined);
  }
  return NextResponse.json({ data: preview });
}
