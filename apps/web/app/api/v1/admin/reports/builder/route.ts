import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { buildReport, validateReportDefinition } from "@/reports/builder";
import { countOrdersInRange, fetchSalesRows } from "@/reports/db-rows";
import { hasPermission } from "@/lib/rbac";

// POST /api/v1/admin/reports/builder — custom report PREVIEW (ADV-8).
// Body: a report definition { dataset, columns, filters, range }.
// Returns the built rows (preview capped at 200; totalRows carries the
// full count — the export route never caps). RBAC: reports.view.
const PREVIEW_CAP = 200;
// Perf S2: a preview must not cost a full-range scan. The order scan
// behind the preview is capped at the query (earliest orders first);
// any range with at most this many orders — the realistic preview
// case — produces byte-identical output to the old unbounded scan.
// Beyond it, the preview is built from the capped window and
// `previewCapped` reports true (totalRows then counts the scanned
// window); the EXPORT route stays unbounded and exact, as before.
const PREVIEW_MAX_ORDERS = 5000;

export async function POST(req: Request) {
  const guard = await requireAdmin("reports.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const body: unknown = await req.json().catch(() => ({}));
  const validated = validateReportDefinition((body as { definition?: unknown })?.definition ?? body);
  if (!validated.ok) {
    return NextResponse.json({ error: { code: "INVALID_DEFINITION", message: validated.message } }, { status: 400 });
  }
  const [rows, ordersInRange] = await Promise.all([
    fetchSalesRows(validated.definition.range, { maxOrders: PREVIEW_MAX_ORDERS }),
    countOrdersInRange(validated.definition.range),
  ]);
  // L6/F11: column labels follow the signed-in staff user's own
  // locale (guard.locale), not the storefront request locale.
  // W1: same masking as the export — preview must not leak what the
  // CSV would mask.
  const built = buildReport(validated.definition, rows, guard.locale, {
    canViewFullPhone: hasPermission(guard.permissions, "customers.view_full_phone"),
  });
  return NextResponse.json({
    data: {
      columns: built.columns,
      rows: built.rows.slice(0, PREVIEW_CAP),
      totalRows: built.rows.length,
      previewCapped: built.rows.length > PREVIEW_CAP || ordersInRange > PREVIEW_MAX_ORDERS,
    },
    meta: { source: "database", dataset: built.dataset },
  });
}
