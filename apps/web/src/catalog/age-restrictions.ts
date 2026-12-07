/**
 * Age-restricted categories — ADV-29 (doc 22), the age gate.
 *
 * Where the data lives: a Settings JSON document, key
 * `catalog.age_restricted_categories`, holding
 * `{ "restrictions": [{ "slug": "<category slug>", "minAge": 18 }] }`
 * (minAge optional per row, default 18). The editor is the card on
 * Settings > Privacy; writes go through the generic audited
 * Settings API like every other document of this kind.
 *
 * What the gate IS — and is NOT: when a cart contains a product
 * from a restricted category, checkout REQUIRES a customer age
 * attestation (a ticked "আমি নিশ্চিত করছি..." box). The
 * attestation is recorded verbatim in the order's create-time note
 * (the house seam — same as the ADV-19 pickup choice and the
 * ADV-22 prescription record). It is a SELF-DECLARATION: no
 * identity document is collected and no birth date is verified,
 * and both the storefront copy and the recorded note say exactly
 * that. The server re-derives the requirement from DB category
 * slugs at submit time (never from the client): an order with a
 * restricted item and no attestation is refused with
 * 400 AGE_ATTESTATION_REQUIRED; there is no bypass.
 *
 * Parsing is tolerant (the pickup-points contract): individual
 * malformed ROWS degrade to the usable rows. But a load FAILURE —
 * the Settings read throwing, or a present-but-unparseable
 * document — is NOT the same as "nothing configured" (F4,
 * 2026-12-07): the old code degraded both to an empty list, so one
 * typo in the document or a transient DB error silently removed
 * EVERY age restriction and the gate failed open. The loaders
 * below therefore split the two cases: loadAgeRestrictionsChecked
 * reports failure explicitly, the GATE paths (orders route,
 * evaluateAgeGateForVariants) fail CLOSED on it (block + surface),
 * and only display-grade readers (PDP badge, admin editor) keep
 * the fail-soft loadAgeRestrictions wrapper. The DEFAULT is an
 * empty restriction list: nothing is age-gated until the merchant
 * configures it.
 */
import { prisma } from "@advance-ecommerce/db";
import { z } from "zod";
import { getSetting } from "@/lib/settings";

export const AGE_RESTRICTIONS_KEY = "catalog.age_restricted_categories";

/** The serialized document when nothing is configured. Exported so
 *  Settings registration and the admin editor compare against the
 *  same canonical string. */
export const EMPTY_AGE_RESTRICTIONS_JSON = "{\"restrictions\":[]}";

export const DEFAULT_MIN_AGE = 18;

export interface AgeRestriction {
  /** Category slug (Category.slug), matched exactly. */
  slug: string;
  minAge: number;
}

const restrictionRowSchema = z.object({
  slug: z.string().trim().min(1).max(80),
  minAge: z.number().int().min(1).max(120).optional(),
});

const documentSchema = z.object({
  restrictions: z.array(z.unknown()),
});

/**
 * Parse a Settings JSON document into restrictions. Returns [] for
 * anything unusable (not JSON / wrong shape) and drops individual
 * bad rows; duplicate slugs keep the STRICTEST (max) minAge.
 */
export function parseAgeRestrictions(raw: string | null | undefined): AgeRestriction[] {
  if (raw === null || raw === undefined || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const doc = documentSchema.safeParse(parsed);
  if (!doc.success) return [];
  const bySlug = new Map<string, number>();
  for (const row of doc.data.restrictions) {
    const r = restrictionRowSchema.safeParse(row);
    if (!r.success) continue;
    const minAge = r.data.minAge ?? DEFAULT_MIN_AGE;
    const existing = bySlug.get(r.data.slug);
    if (existing === undefined || minAge > existing) bySlug.set(r.data.slug, minAge);
  }
  return Array.from(bySlug.entries()).map(([slug, minAge]) => ({ slug, minAge }));
}

/** The outcome of a restrictions load, with "not configured"
 *  (ok, empty list) kept distinct from "could not load" — the
 *  distinction the gate paths fail closed on (see header). */
export type AgeRestrictionsLoad =
  | { ok: true; restrictions: AgeRestriction[] }
  | { ok: false; reason: "settings_read_failed" | "malformed_document" };

/**
 * Load the configured restrictions, reporting failure honestly.
 * NEVER throws. An absent/empty document is a successful load of
 * zero restrictions (nothing configured); a read error or a
 * present-but-unparseable document is a FAILED load.
 */
export async function loadAgeRestrictionsChecked(): Promise<AgeRestrictionsLoad> {
  let raw: string | null;
  try {
    raw = await getSetting(AGE_RESTRICTIONS_KEY);
  } catch {
    return { ok: false, reason: "settings_read_failed" };
  }
  if (raw === null || raw === undefined || raw.trim() === "") {
    return { ok: true, restrictions: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "malformed_document" };
  }
  if (!documentSchema.safeParse(parsed).success) {
    return { ok: false, reason: "malformed_document" };
  }
  // Shape is valid; row-level tolerance (bad rows dropped, strictest
  // duplicate wins) stays with parseAgeRestrictions.
  return { ok: true, restrictions: parseAgeRestrictions(raw) };
}

/**
 * Load the configured restrictions, FAIL-SOFT: any failure reads as
 * "no restrictions". Display-grade callers only (PDP badge, admin
 * editor) — the gate paths must use loadAgeRestrictionsChecked and
 * fail closed instead. NEVER throws.
 */
export async function loadAgeRestrictions(): Promise<AgeRestriction[]> {
  const load = await loadAgeRestrictionsChecked();
  return load.ok ? load.restrictions : [];
}

/** The strictest restriction matching any of the given category
 *  slugs, or null when none of them is restricted. */
export function strictestRestriction(
  categorySlugs: Iterable<string>,
  restrictions: readonly AgeRestriction[],
): AgeRestriction | null {
  const wanted = new Set(categorySlugs);
  let best: AgeRestriction | null = null;
  for (const r of restrictions) {
    if (!wanted.has(r.slug)) continue;
    if (best === null || r.minAge > best.minAge) best = r;
  }
  return best;
}

export interface AgeGateEvaluation {
  required: boolean;
  /** The strictest applicable min age (null when not required). */
  minAge: number | null;
  /** required && an attestation was submitted. */
  ok: boolean;
}

/** The gate decision the orders route enforces (pure, smoke-tested). */
export function evaluateAgeGate(
  categorySlugs: Iterable<string>,
  restrictions: readonly AgeRestriction[],
  attested: boolean,
): AgeGateEvaluation {
  const match = strictestRestriction(categorySlugs, restrictions);
  if (match === null) return { required: false, minAge: null, ok: true };
  return { required: true, minAge: match.minAge, ok: attested };
}

/** PDP helper: the restriction for ONE product's category slug. */
export async function getAgeRestrictionForCategorySlug(slug: string): Promise<AgeRestriction | null> {
  const restrictions = await loadAgeRestrictions();
  return strictestRestriction([slug], restrictions);
}

/**
 * Checkout helper (drives the age-check endpoint AND is mirrored by
 * the orders route's server-side derivation from variant
 * snapshots): resolve each variant's product category slug from
 * the DB and evaluate the cart as a whole.
 */
export async function evaluateAgeGateForVariants(
  variantIds: readonly string[],
  attested: boolean,
): Promise<
  AgeGateEvaluation & {
    restrictedVariantIds: string[];
    /** True when the restrictions could not be loaded at all —
     *  the evaluation failed CLOSED (required, not ok) and callers
     *  must surface an error, never treat the cart as cleared. */
    loadFailed: boolean;
    /** Submitted ids that do not resolve to a live variant row.
     *  When restrictions are configured, any unknown id fails the
     *  gate closed: its category cannot be verified unrestricted. */
    unknownVariantIds: string[];
  }
> {
  if (variantIds.length === 0) {
    return { required: false, minAge: null, ok: true, restrictedVariantIds: [], loadFailed: false, unknownVariantIds: [] };
  }
  // F4: fail CLOSED on a load failure — the old fail-soft load
  // turned a broken config / DB error into "no restrictions", so
  // the gate silently opened for every cart.
  const load = await loadAgeRestrictionsChecked();
  if (!load.ok) {
    return { required: true, minAge: null, ok: false, restrictedVariantIds: [], loadFailed: true, unknownVariantIds: [] };
  }
  const restrictions = load.restrictions;
  if (restrictions.length === 0) {
    return { required: false, minAge: null, ok: true, restrictedVariantIds: [], loadFailed: false, unknownVariantIds: [] };
  }
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: [...variantIds] } },
    select: { id: true, product: { select: { category: { select: { slug: true } } } } },
  });
  // F4: unknown ids fail closed while restrictions are configured.
  // Previously an id that resolved to nothing simply vanished from
  // the evaluation, so a cart of ONLY unknown ids returned
  // ok: true even though none of it could be verified.
  const resolvedIds = new Set(variants.map((v) => v.id));
  const unknownVariantIds = [...new Set(variantIds)].filter((id) => !resolvedIds.has(id));
  if (unknownVariantIds.length > 0) {
    return {
      required: true,
      minAge: Math.max(...restrictions.map((r) => r.minAge)),
      ok: false,
      restrictedVariantIds: [],
      loadFailed: false,
      unknownVariantIds,
    };
  }
  const restrictedSlugs = new Set(restrictions.map((r) => r.slug));
  const restrictedVariantIds = variants
    .filter((v) => restrictedSlugs.has(v.product.category.slug))
    .map((v) => v.id);
  const evaluation = evaluateAgeGate(
    variants.map((v) => v.product.category.slug),
    restrictions,
    attested,
  );
  return { ...evaluation, restrictedVariantIds, loadFailed: false, unknownVariantIds: [] };
}

export const AGE_ATTESTATION_MARKER = "[age-attestation]";

/**
 * The create-time OrderNote lines recording an attestation (bilingual
 * human lines + the machine marker the admin side can scan for).
 * States plainly that this is a self-declaration, NOT verification —
 * the same honesty the prescription record carries.
 */
export function ageAttestationNoteText(minAge: number): string {
  return [
    `বয়স নিশ্চিতকরণ / Age attestation: ক্রেতা নিশ্চিত করেছেন যে তাঁর বয়স কমপক্ষে ${minAge} বছর / the customer confirmed they are at least ${minAge} years old.`,
    "এটি একটি স্ব-ঘোষণা / This is a self-declaration — পরিচয় বা বয়স যাচাই করা হয়নি / identity and age were NOT verified.",
    `${AGE_ATTESTATION_MARKER} minAge=${minAge}`,
  ].join("\n");
}
