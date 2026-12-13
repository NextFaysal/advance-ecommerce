import { NextResponse } from "next/server";
import { marketingMechanicsEnabled } from "@/marketing/docs";
import { loadEmiConfig, toPublicEmiConfig, computeEmiBreakdown, EMI_DISABLED } from "@/marketing/emi";
import {
  allPlans,
  cheapestMonthly,
  eligibility,
  toPublicEmiConfigV2,
  EMI_CONFIG_DISABLED,
  type EmiConfig,
} from "@/payments/emi/engine";
import { emiModuleEnabled, loadEmiConfigV2 } from "@/payments/emi/config";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/public/marketing/emi-config[?total=<poisha>][&bank=<bankId>]
 *
 * Two generations in one response, backward compatible:
 *
 * LEGACY (unchanged): `data.config` + `data.breakdowns` — the
 * display-only marketing EMI (ADV-18B), gated by
 * module.marketing_mechanics, computed from payments.emi.* keys.
 * Existing checkout note keeps working byte-for-byte.
 *
 * REAL EMI (W1): `data.emi` — gated by module.emi + merchant toggle.
 *   {
 *     config: PublicEmiConfigV2,   // enabled, gateway, minOrderPoisha,
 *                                  // enabled banks, tenures + overrides
 *                                  // with CUSTOMER-facing rateBps
 *     eligibility: { eligible, reason, minOrderPoisha } | null,
 *     plans: EmiPlanQuote[],       // priced for ?total (bank terms
 *                                  // when &bank= given, else defaults)
 *     cheapest: { months, monthlyPoisha } | null
 *   }
 * eligibility/plans/cheapest are null/[] without ?total=, and plans
 * is [] when ineligible or the module is off. All pricing is computed
 * server-side by the EMI engine — clients never do EMI math.
 * meta.displayOnly stays true until the order/payment wave lands:
 * nothing here charges anyone yet.
 */
export async function GET(req: Request) {
  // EMI W4 abuse guard: bank/tenure terms are public by design (the
  // storefront publishes them), so this is a load guard, not a
  // secrecy guard — generous enough for PDP traffic behind shared
  // BD NAT, tight enough to stop scripted enumeration hammering.
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
  const limit = await checkRateLimit(`emi-config:${ip}`, 300, 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many requests — please try again later. / অনেকবার অনুরোধ হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।" } },
      { status: 429 },
    );
  }
  await ensureDbFeatureFlags().catch(() => {});
  const params = new URL(req.url).searchParams;
  const totalRaw = params.get("total");
  const total = totalRaw === null ? null : Number.parseInt(totalRaw, 10);
  const bankId = params.get("bank");
  const hasTotal = total !== null && Number.isFinite(total) && total > 0;

  // Legacy display block (unchanged behaviour while module.emi is
  // OFF). Once the real module is activated the real config is the
  // only EMI truth: legacy breakdowns are suppressed so no surface
  // can quote superseded display terms.
  let legacyConfig = toPublicEmiConfig(EMI_DISABLED);
  let breakdowns: ReturnType<typeof computeEmiBreakdown> = [];
  if (marketingMechanicsEnabled()) {
    const config = await loadEmiConfig().catch(() => EMI_DISABLED);
    legacyConfig = toPublicEmiConfig(config);
    breakdowns =
      hasTotal && !emiModuleEnabled() ? computeEmiBreakdown(total, config) : [];
  }

  // Real EMI block.
  let emiConfig: EmiConfig | null = null;
  if (emiModuleEnabled()) {
    emiConfig = await loadEmiConfigV2().catch(() => null);
  }
  const emi =
    emiConfig === null
      ? {
          config: toPublicEmiConfigV2(EMI_CONFIG_DISABLED),
          eligibility: null,
          plans: [],
          cheapest: null,
        }
      : {
          config: toPublicEmiConfigV2(emiConfig),
          eligibility: hasTotal ? eligibility(total, emiConfig) : null,
          plans: hasTotal ? allPlans(total, emiConfig, bankId) : [],
          cheapest: hasTotal ? cheapestMonthly(total, emiConfig, bankId) : null,
        };

  return NextResponse.json({
    data: { config: legacyConfig, breakdowns, emi },
    meta: {
      displayOnly: true,
      ...(marketingMechanicsEnabled() ? {} : { feature: "off" }),
      emiModule: emiModuleEnabled() ? "on" : "off",
    },
  });
}
