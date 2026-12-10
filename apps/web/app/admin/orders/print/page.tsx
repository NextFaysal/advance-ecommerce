import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import OrderPrintPage from "./print-client";

// Print centre — server gate (wave C, permission alignment).
// The print centre renders full invoices / packing slips for bulk
// selections; it previously rode on the detail API's orders.view
// alone, leaving the dedicated orders.print catalogue key dead.
// The page now checks orders.print server-side (the W1 page-gate
// pattern); the client centre itself lives in ./print-client.tsx.
// Holders: Manager + Order Processor in the default roles (plus
// Owner/Developer). The single-invoice PDF route keeps its own
// documented orders.view guard.
export default async function OrderPrintCentrePage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("orders.print");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="orders.print" locale={locale} />
      </main>
    );
  }
  return <OrderPrintPage />;
}
