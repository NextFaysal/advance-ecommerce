/**
 * Vendor portal page gate (Phase 4, server-only): portal flag +
 * session (status/sessionVersion re-checked in portal-auth, so a
 * suspended vendor's old token lands on login). Returns the vendor
 * row, or renders the locked card / redirects to login.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getRequestLocale } from "@/i18n/server";
import type { Locale } from "@/i18n/locale";
import {
  isVendorPortalEnabled, isVendorPortalMoneyEnabled,
  VENDOR_SESSION_COOKIE, verifyVendorSessionToken,
} from "@/vendors/portal-auth";

export interface VendorPageContext {
  locale: Locale;
  vendorId: string;
  vendor: NonNullable<Awaited<ReturnType<typeof prisma.vendor.findFirst>>>;
  /** Both flags on: product/money writes allowed. */
  canWrite: boolean;
}

export async function requireVendorPage(): Promise<
  { locked: true; locale: Locale } | { locked: false; ctx: VendorPageContext }
> {
  await ensureDbFeatureFlags().catch(() => {});
  const locale = await getRequestLocale();
  if (!isVendorPortalEnabled()) return { locked: true, locale };
  const store = await cookies();
  const vendorId = await verifyVendorSessionToken(store.get(VENDOR_SESSION_COOKIE)?.value);
  if (!vendorId) redirect("/vendor/login");
  const vendor = await prisma.vendor.findFirst({ where: { id: vendorId, deletedAt: null } });
  if (!vendor || (vendor.status !== "PENDING" && vendor.status !== "ACTIVE")) {
    redirect("/vendor/login");
  }
  return {
    locked: false,
    ctx: { locale, vendorId, vendor, canWrite: isVendorPortalMoneyEnabled() },
  };
}
