/**
 * Real EMI configuration — server persistence (W1, 2026-12-13).
 *
 * STORAGE: ONE Setting JSON document, key `payments.emi.config`
 * (the b2b.groups doc pattern): the config is machine-shaped, so it
 * bypasses the generic settings API — which rejects unregistered
 * keys by design, and this key is deliberately NOT registered in
 * SETTING_DEFAULTS so the generic POST can never write an unvalidated
 * EMI price book. Writes go through the admin EMI route only
 * (validateEmiConfig + audited settings.update). Nothing here is
 * secret: banks/rates/bearer are published to the storefront in
 * customer-facing form (see toPublicEmiConfigV2).
 *
 * LEGACY KEYS: payments.emi.enabled / .months / .surcharge_bps /
 * .min_order_poisha stay exactly as they were and keep driving the
 * display-only marketing note when module.emi is OFF. They are NOT
 * migrated into the doc and NOT mirror-written on save: a single
 * legacy surcharge cannot represent per-tenure/per-bank bearer terms,
 * and mirroring would risk showing 0% display terms the merchant
 * never agreed. When module.emi is ON, display surfaces prefer the
 * real engine; the legacy keys become inert.
 *
 * FLAG: `module.emi` (seeded OFF, developer-activated like every
 * paid add-on). OFF hides the admin nav/rail/index entries for
 * everyone (dynamic sidebar rule), locks the settings page, and
 * makes every consumer treat EMI as unavailable. Config `enabled`
 * is the merchant's own on/off inside an activated module — both
 * must be on for EMI to be offered.
 */
import { prisma } from "@advance-ecommerce/db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getSetting, invalidateSettingCache } from "@/lib/settings";
import {
  parseEmiConfigDoc,
  validateEmiConfig,
  type EmiConfig,
} from "./engine";

export const EMI_FLAG = "module.emi";
export const EMI_CONFIG_SETTING_KEY = "payments.emi.config";

export function emiModuleEnabled(): boolean {
  return isFeatureEnabled(EMI_FLAG);
}

/** Load the merchant EMI config. Absent doc -> seed defaults
 *  (disabled); corrupt doc -> disabled-safe empty (engine rules).
 *  Read through getSetting for its memo/cache — PDP-hot path. */
export async function loadEmiConfigV2(): Promise<EmiConfig> {
  const raw = await getSetting(EMI_CONFIG_SETTING_KEY).catch(() => null);
  return parseEmiConfigDoc(raw);
}

/** True only when the module flag AND the merchant toggle are on —
 *  the single gate later waves check before offering EMI. */
export async function emiOffered(): Promise<{ offered: boolean; config: EmiConfig }> {
  const config = await loadEmiConfigV2();
  return { offered: emiModuleEnabled() && config.enabled, config };
}

/**
 * Persist a validated config doc. Callers MUST run validateEmiConfig
 * first (the admin route does, and audits); this re-validates as a
 * belt-and-braces seam so no future caller can store a bad doc.
 */
export async function saveEmiConfigV2(config: EmiConfig, actorId: string): Promise<EmiConfig> {
  const result = validateEmiConfig(config);
  if (!result.ok) {
    throw new Error(`Invalid EMI config: ${result.problems.join("; ")}`);
  }
  const value = JSON.stringify(result.config);
  await prisma.setting.upsert({
    where: { key: EMI_CONFIG_SETTING_KEY },
    create: {
      key: EMI_CONFIG_SETTING_KEY,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "payment",
      description:
        "Real EMI configuration (JSON v2): banks, tenures, per-tenure/bank rates + interest bearer, minimum amount. Edited via Admin > Settings > EMI.",
      updatedById: actorId,
    },
    update: { value, valueEncrypted: false, updatedById: actorId },
  });
  invalidateSettingCache(EMI_CONFIG_SETTING_KEY);
  return result.config;
}
