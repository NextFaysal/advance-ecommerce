import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card } from "@/components/ui/card";
import { isFlashSaleLive, type FlashSaleWithItems } from "@/marketing/flash-sale";
import { listCouponsDb, listFlashSalesDb } from "@/marketing/repository";
import { listCampaignsDb } from "@/marketing/bulk-send";
import type { CouponRecord } from "@/marketing/service";
import type { Campaign } from "@/marketing/campaign";
import { listAllProducts } from "@/catalog/server-read";
import { loyaltyStore } from "@/loyalty/db-store";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import CouponForm from "./coupon-form";
import CouponManager from "./coupon-manager";
import CampaignEstimate from "./campaign-estimate";
import CampaignManager from "./campaign-manager";
import BirthdayCard from "./birthday-card";
import FlashSaleManager, { type FlashSalePickerProduct } from "./flash-sale-manager";
import { adminPageMetadata } from "@/admin/page-title";
export const generateMetadata = () => adminPageMetadata("/admin/marketing");

// Marketing admin — flash-sale data pipe added 2026-10-25; coupons,
// campaigns and the abandoned section made honest the same day.
// COUPONS ARE REAL: list + toggle read/write the Coupon table through
// src/marketing/repository + /api/v1/admin/coupons (create form posts
// to the same API). CAMPAIGNS REALLY SEND (CRM W5): the bulk-send
// engine dispatches SMS/email/WhatsApp/push to consented customers
// with per-recipient status; provider-not-configured reads as
// failed, never fake-sent. FLASH SALES ARE
// REAL: listFlashSalesDb + /api/v1/admin/flash-sales, and a live sale
// surfaces on the storefront via getLiveFlashSale().
// ABANDONED CART (updated wave 22, doc 17 O4): checkout now CAPTURES
// abandoned checkouts for real (AbandonedCheckout rows via
// POST /api/v1/public/checkout/capture once a shopper enters a valid
// phone with a non-empty cart). Recovery work (call tasks, convert to
// order, dismiss) lives on its own page, /admin/abandoned; the section
// below points there instead of duplicating the list. The guest cart
// itself still lives in the browser — capture records the checkout
// attempt, not the cart.

export const dynamic = "force-dynamic";

export default async function AdminMarketingPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("marketing.coupon");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="marketing.coupon" locale={locale} />
      </main>
    );
  }
  const nowIso = new Date().toISOString();

  // Coupons: real DB read. A failed read renders the manager's honest
  // "database unavailable" state — never sample rows.
  let coupons: CouponRecord[] = [];
  let couponsDbReady = true;
  try {
    coupons = await listCouponsDb();
  } catch {
    couponsDbReady = false;
  }

  // Campaigns: real DB read, same honesty rule as coupons.
  let campaigns: Campaign[] = [];
  let campaignsDbReady = true;
  try {
    campaigns = await listCampaignsDb();
  } catch {
    campaignsDbReady = false;
  }

  // Flash sales: real DB read. A failed read renders the manager's
  // honest "database unavailable" state — never sample rows.
  let flashSales: FlashSaleWithItems[] = [];
  let flashDbReady = true;
  try {
    flashSales = await listFlashSalesDb();
  } catch {
    flashDbReady = false;
  }
  const liveSales = flashSales.filter((s) => isFlashSaleLive(s, nowIso)).length;

  // Item-picker catalogue: slimmed to display fields only — the admin
  // Product shape carries costPoisha, which must NOT be serialized
  // into this page's client payload (see src/catalog/server-read).
  const catalogProducts = await listAllProducts();
  const pickerProducts: FlashSalePickerProduct[] = catalogProducts.map((p) => ({
    id: p.id,
    titleBn: p.title.bn,
    titleEn: p.title.en,
    slug: p.slug,
    status: p.status,
    variants: p.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      attributesLabel: Object.values(v.attributes).filter(Boolean).join(" / "),
      pricePoisha: v.pricePoisha,
      stock: v.stock,
      isActive: v.isActive,
    })),
  }));

  // Affiliate partners for the coupon form's picker (slim: code +
  // name + status only — never phone). Fail-safe [] keeps the
  // hand-typed code field working.
  const affiliates = (await loyaltyStore.listAffiliates().catch(() => [])).map((a) => ({
    code: a.code,
    name: a.name,
    status: a.status,
  }));
  const activeCoupons = coupons.filter((c) => c.isActive).length;
  const openCampaigns = campaigns.filter((c) => c.status === "draft" || c.status === "scheduled").length;

  return (
    <main>
      <PageHeader
        title="মার্কেটিং"
        description={locale === "bn" ? "কুপন, ক্যাম্পেইন ও ফ্ল্যাশ সেল এখান থেকে পরিচালনা করুন। সম্মতিপ্রাপ্ত কাস্টমারদের কাছে SMS, ইমেইল, WhatsApp ও Push-এ ক্যাম্পেইন পাঠানো হয়।" : "Manage coupons, campaigns and flash sales here. Campaigns are sent by SMS, email, WhatsApp and push to customers who agreed to receive them."}
        breadcrumb={locale === "bn" ? "অ্যাডমিন / মার্কেটিং" : "Admin / Marketing"}
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="সক্রিয় কুপন"
          value={couponsDbReady ? String(activeCoupons) : "—"}
          delta={couponsDbReady ? "আসল ডেটা" : "ডাটাবেস নেই"}
          icon="🏷️"
        />
        <StatCard label="চলমান ফ্ল্যাশ সেল" value={flashDbReady ? String(liveSales) : "—"} delta={flashDbReady ? "আসল ডেটা" : "ডাটাবেস নেই"} icon="⚡" />
        <StatCard
          label="ক্যাম্পেইন (খসড়া/নির্ধারিত)"
          value={campaignsDbReady ? String(openCampaigns) : "—"}
          delta={campaignsDbReady ? "আসল ডেটা" : "ডাটাবেস নেই"}
          icon="📣"
        />
        <StatCard label="পরিত্যক্ত কার্ট ফলো-আপ" value="—" delta="/admin/abandoned পেজে" deltaTone="up" icon="🛒" />
      </div>

      <h2 className="mb-3 text-lg font-semibold text-text-main">কুপনসমূহ</h2>
      <CouponManager initialCoupons={coupons} dbReady={couponsDbReady} />

      <div className="mt-6">
        <CouponForm affiliates={affiliates} />
      </div>

      <h2 className="mb-3 mt-8 text-lg font-semibold text-text-main">ফ্ল্যাশ সেল</h2>
      <FlashSaleManager initialSales={flashSales} dbReady={flashDbReady} products={pickerProducts} />

      <h2 className="mb-3 mt-8 text-lg font-semibold text-text-main">ক্যাম্পেইন</h2>
      <CampaignManager initialCampaigns={campaigns} dbReady={campaignsDbReady} />

      <div className="mt-6">
        <CampaignEstimate />
      </div>

      <BirthdayCard />

      <h2 className="mb-3 mt-8 text-lg font-semibold text-text-main">পরিত্যক্ত কার্ট ফলো-আপ</h2>
      <Card>
        <h3 className="font-semibold text-text-main">পরিত্যক্ত চেকআউট এখন ধরা পড়ে</h3>
        <p className="mt-1 text-sm leading-relaxed text-text-muted">
          ক্রেতা চেকআউটে সঠিক ফোন নম্বর দিয়ে কার্ট ফেলে চলে গেলে সেই চেষ্টাটি সংরক্ষিত
          হয় (৭ দিন মেয়াদে)। ফলো-আপের তালিকা, কল টাস্ক তৈরি, সরাসরি অর্ডারে রূপান্তর ও
          বাতিল — সব কাজ আলাদা পেজে হয়:{" "}
          <Link href="/admin/abandoned" className="font-semibold text-primary-strong hover:underline">
            পরিত্যক্ত চেকআউট পেজে যান
          </Link>
          । SMS/ইমেইল দিয়ে স্বয়ংক্রিয় ফলো-আপ পাঠানো হবে ওয়ার্কার ও গেটওয়ে চালু হওয়ার পর।
        </p>
      </Card>
    </main>
  );
}
