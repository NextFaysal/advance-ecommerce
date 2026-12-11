/**
 * Admin customer segment by id — /api/v1/admin/customers/segments/[id]
 * (CRM W4). GET customers.view; PUT/DELETE customers.edit. Update
 * recomputes + caches the count; every write is audit-logged.
 * Note: the static sibling "preview" route wins over [id]="preview"
 * in Next routing — segment ids are cuids, never the literal preview.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { countSegment, validateRules } from "@/customers/segments";
import {
  parseSegmentWriteBody,
  requireSegmentPermission,
  segmentErr,
  serializeSegment,
} from "@/customers/segment-http";
import { writeAudit } from "@/lib/audit";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireSegmentPermission("customers.view");
  if (!auth.ok) return auth.response;
  const row = await prisma.customerSegment.findUnique({ where: { id: params.id } });
  if (!row) return segmentErr("NOT_FOUND", "Segment not found.", 404);
  const validated = validateRules(row.rules);
  const liveCount = validated.ok
    ? await countSegment(validated.rules).catch(() => undefined)
    : undefined;
  return NextResponse.json({ data: { segment: serializeSegment(row, liveCount) } });
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireSegmentPermission("customers.edit");
  if (!auth.ok) return auth.response;
  const existing = await prisma.customerSegment.findUnique({ where: { id: params.id } });
  if (!existing) return segmentErr("NOT_FOUND", "Segment not found.", 404);
  const body: unknown = await req.json().catch(() => null);
  const parsed = parseSegmentWriteBody(body);
  if (!parsed.ok) {
    return segmentErr("VALIDATION_ERROR", "Segment invalid.", 400, parsed.errors);
  }
  const { name, description, rules } = parsed.input;
  const count = await countSegment(rules);
  const row = await prisma.customerSegment.update({
    where: { id: params.id },
    data: {
      name,
      description,
      rules: rules as never,
      cachedCount: count,
      cachedAt: new Date(),
    },
  });
  await writeAudit({
    actorId: auth.user.id,
    action: "customers.segment.update",
    entityType: "CustomerSegment",
    entityId: row.id,
    beforeJson: { name: existing.name, rules: existing.rules as never },
    afterJson: { name, rules, cachedCount: count },
  });
  return NextResponse.json({ data: { segment: serializeSegment(row, count) } });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireSegmentPermission("customers.edit");
  if (!auth.ok) return auth.response;
  const existing = await prisma.customerSegment.findUnique({ where: { id: params.id } });
  if (!existing) return segmentErr("NOT_FOUND", "Segment not found.", 404);
  await prisma.customerSegment.delete({ where: { id: params.id } });
  await writeAudit({
    actorId: auth.user.id,
    action: "customers.segment.delete",
    entityType: "CustomerSegment",
    entityId: params.id,
    beforeJson: { name: existing.name, rules: existing.rules as never },
  });
  return NextResponse.json({ data: { deleted: true } });
}
