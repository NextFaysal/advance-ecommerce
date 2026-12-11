/**
 * B2B wholesale quantity tiers admin — /api/v1/admin/b2b/tiers
 * (W7, 2026-12-11; audit Medium #8).
 *
 * GET -> the `b2b.tiers` Setting doc + display metadata for the
 *        variants that already carry tiers. Adding a variant uses
 *        the quotations variant-search endpoint (b2b.view), the
 *        same picker staff quotations use.
 * PUT -> replace the whole doc. Guarded by requireB2bAdmin
 *        (module.b2b flag -> session -> b2b.view / b2b.manage).
 *        Unlike the groups route this does NOT also require
 *        module.b2b_portal: tiers are price-book data staff may
 *        prepare while the portal is off (audit Medium #10's
 *        split-flag trap is not repeated here); they only surface
 *        to buyers through the portal/RFQ paths. Writes are
 *        reason-required and audited (settings.update on the
 *        Setting doc, the groups/IP-rules pattern).
 *
 * Validation is total: the zod doc schema (minQty >= 2, strictly
 * ascending, strictly decreasing prices / increasing global
 * discount) AND live referential integrity (every variant key is a
 * real variant, no tier price above current catalogue). Any problem
 * rejects the WHOLE write with all problems listed.
 *
 * Pricing rule (src/b2b/group-pricing.ts): group override wins
 * outright; otherwise the buyer pays the lowest of { applicable
 * quantity tier, group discount, catalogue } at the line quantity.
 * Editing tiers never re-prices an existing quotation.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import {
  B2B_TIERS_SETTING_KEY,
  b2bTiersDocSchema,
  listB2bTierVariantOptions,
  readB2bTiersDoc,
  validateB2bTiersDocReferences,
  writeB2bTiersDoc,
} from "@/b2b/group-pricing";
import { writeAudit } from "@/lib/audit";
import { invalidateSettingCache } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });

  const tiers = await readB2bTiersDoc();
  const variants = await listB2bTierVariantOptions(Object.keys(tiers.variantTiers));
  return NextResponse.json({
    data: { tiers, variants },
    meta: { persistence: "database", settingKey: B2B_TIERS_SETTING_KEY },
  });
}

const putSchema = z.object({
  tiers: b2bTiersDocSchema,
  reason: z.string().trim().min(1, "Reason is required for a pricing change."),
});

export async function PUT(req: Request) {
  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });

  const body = await req.json().catch(() => null);
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Quantity tier input invalid — nothing was saved.",
          details: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
        },
      },
      { status: 400 },
    );
  }

  const referenceProblems = await validateB2bTiersDocReferences(parsed.data.tiers);
  if (referenceProblems.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_REFERENCES",
          message: "Quantity tiers reference records that do not exist or exceed catalogue — nothing was saved.",
          details: referenceProblems,
        },
      },
      { status: 400 },
    );
  }

  const previous = await readB2bTiersDoc().catch(() => null);
  try {
    await writeB2bTiersDoc(parsed.data.tiers, guard.userId);
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "SETTINGS_SAVE_FAILED",
          message: "Quantity tiers could not be saved — database unavailable.",
        },
      },
      { status: 503 },
    );
  }
  invalidateSettingCache(B2B_TIERS_SETTING_KEY);
  await writeAudit({
    actorId: guard.userId,
    action: "settings.update",
    entityType: "Setting",
    entityId: B2B_TIERS_SETTING_KEY,
    beforeJson: previous
      ? {
          variantTiers: previous.variantTiers as unknown as Record<string, unknown>,
          globalTiers: previous.globalTiers as unknown as Record<string, unknown>[],
        }
      : null,
    afterJson: {
      variantTiers: parsed.data.tiers.variantTiers as unknown as Record<string, unknown>,
      globalTiers: parsed.data.tiers.globalTiers as unknown as Record<string, unknown>[],
    },
    reason: parsed.data.reason,
  });
  return NextResponse.json({
    data: { tiers: parsed.data.tiers },
    meta: { saved: true, persistence: "database" },
  });
}
