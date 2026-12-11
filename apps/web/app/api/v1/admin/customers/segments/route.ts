/**
 * Admin customer segments — /api/v1/admin/customers/segments (CRM W4).
 * GET  list with live counts (customers.view). Live counts are real
 *      resolutions, never the cache dressed up as current; the cache
 *      (cachedCount/cachedAt) is refreshed on save/preview only.
 * POST create (customers.edit); count computed + cached at save.
 * Rule JSON v1: src/customers/segments.ts header (W5 consumes it).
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

export async function GET() {
  const auth = await requireSegmentPermission("customers.view");
  if (!auth.ok) return auth.response;
  const rows = await prisma.customerSegment.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  const segments = await Promise.all(
    rows.map(async (row) => {
      const validated = validateRules(row.rules);
      const liveCount = validated.ok
        ? await countSegment(validated.rules).catch(() => undefined)
        : undefined;
      return serializeSegment(row, liveCount);
    }),
  );
  return NextResponse.json({ data: { segments }, meta: { total: segments.length } });
}

export async function POST(req: Request) {
  const auth = await requireSegmentPermission("customers.edit");
  if (!auth.ok) return auth.response;
  const body: unknown = await req.json().catch(() => null);
  const parsed = parseSegmentWriteBody(body);
  if (!parsed.ok) {
    return segmentErr("VALIDATION_ERROR", "Segment invalid.", 400, parsed.errors);
  }
  const { name, description, rules } = parsed.input;
  const count = await countSegment(rules);
  const row = await prisma.customerSegment.create({
    data: {
      name,
      description,
      rules: rules as never,
      cachedCount: count,
      cachedAt: new Date(),
      createdById: auth.user.id,
    },
  });
  await writeAudit({
    actorId: auth.user.id,
    action: "customers.segment.create",
    entityType: "CustomerSegment",
    entityId: row.id,
    afterJson: { name, rules, cachedCount: count },
  });
  return NextResponse.json(
    { data: { segment: serializeSegment(row, count) } },
    { status: 201 },
  );
}
