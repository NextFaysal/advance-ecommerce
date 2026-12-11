/**
 * GET /api/v1/admin/customers/export — customer CSV export
 * (CRM W2, customers.export). Respects the same filters as the
 * list (shared builder in src/customers/admin-core). Phone is
 * MASKED unless the viewer also holds customers.view_full_phone —
 * the export permission alone never unmasks (audit §6 report-builder
 * leak is the anti-pattern). Capped at 10,000 rows; truncation is
 * honest: X-Export-Truncated header + a trailing note row + the
 * audit entry records exported vs total. Every export is audited
 * (customers.export is a SENSITIVE_ACTION) with row count and
 * masked/full state.
 */
import { prisma } from "@advance-ecommerce/db";
import { hasPermission, phoneForViewer } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { customerWhere, filtersFromSearchParams, requestMeta } from "@/customers/admin-core";
import { requireCustomerAdmin } from "@/customers/admin-guard";

const EXPORT_CAP = 10_000;

function csvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  const auth = await requireCustomerAdmin("customers.export");
  if ("error" in auth) return auth.error;
  const session = auth.session;
  const canSeeFullPhone = hasPermission(session.user.permissions, "customers.view_full_phone");

  const url = new URL(req.url);
  const filters = filtersFromSearchParams(url.searchParams);
  const where = await customerWhere(filters);

  const total = await prisma.customer.count({ where: where as never });
  const rows = await prisma.customer.findMany({
    where: where as never,
    orderBy: { createdAt: "desc" },
    take: EXPORT_CAP,
    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      tags: true,
      blocked: true,
      birthDate: true,
      createdAt: true,
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      storeCreditBalancePoisha: true,
    },
  });
  const ids = rows.map((r) => r.id);

  const [orderAgg, deliveredAgg, addresses] = await Promise.all([
    ids.length
      ? prisma.order.groupBy({
          by: ["customerId"],
          where: { customerId: { in: ids }, deletedAt: null },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    ids.length
      ? prisma.order.groupBy({
          by: ["customerId"],
          where: { customerId: { in: ids }, deletedAt: null, status: "DELIVERED" },
          _count: { _all: true },
          _sum: { totalPoisha: true },
        })
      : Promise.resolve([]),
    ids.length
      ? prisma.address.findMany({
          where: { customerId: { in: ids } },
          select: { customerId: true, district: true, isDefault: true },
          orderBy: { isDefault: "desc" },
        })
      : Promise.resolve([]),
  ]);
  const totalOrders = new Map(orderAgg.map((g) => [g.customerId, g._count._all]));
  const delivered = new Map(
    deliveredAgg.map((g) => [g.customerId, { count: g._count._all, poisha: g._sum.totalPoisha ?? 0 }]),
  );
  const districtByCustomer = new Map<string, string>();
  for (const a of addresses) {
    if (!districtByCustomer.has(a.customerId)) districtByCustomer.set(a.customerId, a.district);
  }

  const header = [
    "id", "name", "phone", "email", "tags", "blocked", "birthDate", "district",
    "totalOrders", "deliveredOrders", "lifetimeValuePoisha", "storeCreditBalancePoisha",
    "consentSms", "consentEmail", "consentWhatsapp", "createdAt",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    const d = delivered.get(r.id);
    lines.push(
      [
        r.id,
        r.name,
        phoneForViewer(r.phone, session.user.permissions) ?? "",
        r.email ?? "",
        r.tags.join(";"),
        r.blocked ? "yes" : "no",
        r.birthDate?.toISOString().slice(0, 10) ?? "",
        districtByCustomer.get(r.id) ?? "",
        totalOrders.get(r.id) ?? 0,
        d?.count ?? 0,
        d?.poisha ?? 0,
        r.storeCreditBalancePoisha,
        r.marketingConsentSms ? "yes" : "no",
        r.marketingConsentEmail ? "yes" : "no",
        r.marketingConsentWhatsapp ? "yes" : "no",
        r.createdAt.toISOString(),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  const truncated = total > rows.length;
  if (truncated) {
    lines.push(
      `# TRUNCATED: exported ${rows.length} of ${total} matching customers (cap ${EXPORT_CAP}). Narrow the filters to export the rest.`,
    );
  }

  await writeAudit({
    actorId: session.user.id,
    action: "customers.export",
    entityType: "Customer",
    entityId: null,
    afterJson: {
      rowsExported: rows.length,
      totalMatching: total,
      truncated,
      phones: canSeeFullPhone ? "full" : "masked",
      filters: { ...filters },
    },
    reason: `Customer CSV export: ${rows.length} rows, phones ${canSeeFullPhone ? "full" : "masked"}`,
    ...requestMeta(req),
  });

  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="customers-export.csv"`,
      "x-export-rows": String(rows.length),
      "x-export-total": String(total),
      "x-export-truncated": truncated ? "true" : "false",
      "x-export-phones": canSeeFullPhone ? "full" : "masked",
    },
  });
}
