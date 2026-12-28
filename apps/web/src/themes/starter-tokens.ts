/**
 * Starter tokens per theme package — the hand-authored token set a
 * catalog instance copies at creation (Admin → Appearance → Themes,
 * "থিম হিসেবে যোগ করুন").
 *
 * Wave E5 (2026-12-29): this map is ALSO the read-time fallback for
 * existing instances. theme-repository merges these UNDER an
 * instance's stored tokens (instance values always win; only keys
 * the instance lacks are filled), so a starter improvement shipped
 * in code — e.g. Bazaar's authored dark delta, or new light keys
 * like --c-brand — reaches installs whose DB instance was created
 * before it existed, without a DB write or re-adding the theme.
 * Merchant colours stored on the instance are preserved exactly.
 *
 * Aurora has no entry: it has no hand-authored starter set (its
 * instances carry platform-default tokens), so nothing is merged
 * under Aurora instances.
 */
import type { ThemeTokens } from "@/lib/themes";
import { BAZAAR_TOKENS } from "./bazaar/tokens";
import { BOIGHOR_TOKENS } from "./boighor/tokens";
import { CIRCUIT_TOKENS } from "./circuit/tokens";
import { HAAT_TOKENS } from "./haat/tokens";
import { NEEL_TOKENS } from "./neel/tokens";
import { SHOBJI_TOKENS } from "./shobji/tokens";

export const PACKAGE_STARTER_TOKENS: Record<string, ThemeTokens> = {
  bazaar: BAZAAR_TOKENS,
  boighor: BOIGHOR_TOKENS,
  circuit: CIRCUIT_TOKENS,
  haat: HAAT_TOKENS,
  neel: NEEL_TOKENS,
  shobji: SHOBJI_TOKENS,
};
