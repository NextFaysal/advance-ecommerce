/**
 * Sourcing landed-cost calculation history — Wave 4C (doc 36, item A18).
 *
 * src/sourcing/landed.ts is a pure calculator: it computed a landed
 * cost and the result vanished when the tab closed. This module
 * persists each calculation the merchant chooses to save.
 *
 * Persistence choice (NO schema change this wave): there is no
 * SourcingCalculation table. Calculations persist as ONE JSON
 * document in the Setting table under the key
 * `sourcing.calculations`, written directly via prisma.setting.upsert
 * + invalidateSettingCache — the established doc-store pattern used by
 * orders.workflow_stages, orders.approvals, customers.notes.<id> and
 * warehouse.pick_lists (the generic setSetting() rejects unregistered
 * keys, so doc stores write directly). Honest label: this is a
 * Setting document, not a dedicated table — fine for a capped history
 * (MAX_CALCULATIONS entries, newest first); a dedicated table is the
 * move only if per-calculation querying is ever needed.
 *
 * The breakdown/margins stored here are ALWAYS recomputed server-side
 * by computeLandedCost() from the saved inputs (see the API route) —
 * a client-supplied breakdown is never trusted or stored.
 *
 * Reads fail SAFE: a missing/corrupt doc = empty history. Writes
 * throw on DB failure — the route reports 503 rather than claiming a
 * save that did not happen.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { invalidateSettingCache } from "@/lib/settings";
import type { LandedBreakdown, LandedInputs, MarginRow } from "./landed";

export const SOURCING_CALCULATIONS_DOC_KEY = "sourcing.calculations";

/** History cap: the doc keeps at most this many calculations. */
export const MAX_SOURCING_CALCULATIONS = 100;

export interface SourcingCalculation {
  id: string;
  /** Merchant label for the product this calculation is for. */
  label: string;
  /** Supplier label (shop / supplier name), merchant-typed; may be "". */
  supplier: string;
  /** Foreign currency code the unit/shipping prices were entered in. */
  currency: string;
  inputs: LandedInputs;
  breakdown: LandedBreakdown;
  margins: MarginRow[];
  /** Staff user id that saved the calculation. */
  createdBy: string;
  /** ISO timestamp. */
  createdAt: string;
}

const landedInputsSchema = z.object({
  unitPriceForeign: z.string(),
  rateTaka: z.string(),
  quantity: z.number(),
  shippingForeign: z.string(),
  dutyPercent: z.string(),
  localTransportTaka: z.string(),
});

const breakdownSchema = z.object({
  goodsPoishaPerUnit: z.number(),
  shippingPoishaPerUnit: z.number(),
  cifPoishaPerUnit: z.number(),
  dutyPoishaPerUnit: z.number(),
  localPoishaPerUnit: z.number(),
  landedPoishaPerUnit: z.number(),
  landedPoishaTotal: z.number(),
});

const marginRowSchema = z.object({
  marginPercent: z.number(),
  sellPoisha: z.number(),
  profitPoisha: z.number(),
});

const calculationSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  supplier: z.string(),
  currency: z.string(),
  inputs: landedInputsSchema,
  breakdown: breakdownSchema,
  margins: z.array(marginRowSchema),
  createdBy: z.string(),
  createdAt: z.string(),
});

const docSchema = z.object({ calculations: z.array(calculationSchema) });

/** Stored calculations, newest first. Never throws — corrupt = []. */
export async function loadSourcingCalculations(): Promise<SourcingCalculation[]> {
  try {
    const row = await prisma.setting.findUnique({ where: { key: SOURCING_CALCULATIONS_DOC_KEY } });
    if (!row || row.valueEncrypted) return [];
    const parsed = docSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data.calculations : [];
  } catch {
    return [];
  }
}

async function saveSourcingCalculationsDoc(calculations: SourcingCalculation[], actorId: string): Promise<void> {
  const value = JSON.stringify({ calculations: calculations.slice(0, MAX_SOURCING_CALCULATIONS) });
  await prisma.setting.upsert({
    where: { key: SOURCING_CALCULATIONS_DOC_KEY },
    create: {
      key: SOURCING_CALCULATIONS_DOC_KEY,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "general",
      description: "Saved landed-cost calculations document (JSON, doc 36 A18) — Setting doc store, not a dedicated table",
      updatedById: actorId,
    },
    update: { value, valueEncrypted: false, updatedById: actorId },
  });
  invalidateSettingCache(SOURCING_CALCULATIONS_DOC_KEY);
}

/** Prepend one calculation (newest first, capped). Throws on DB failure. */
export async function appendSourcingCalculation(input: {
  label: string;
  supplier: string;
  currency: string;
  inputs: LandedInputs;
  breakdown: LandedBreakdown;
  margins: MarginRow[];
  createdBy: string;
}): Promise<SourcingCalculation> {
  const existing = await loadSourcingCalculations();
  const entry: SourcingCalculation = {
    id: randomUUID(),
    label: input.label,
    supplier: input.supplier,
    currency: input.currency,
    inputs: input.inputs,
    breakdown: input.breakdown,
    margins: input.margins,
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
  };
  await saveSourcingCalculationsDoc([entry, ...existing], input.createdBy);
  return entry;
}

/** Remove one calculation by id. Returns false when it did not exist. */
export async function deleteSourcingCalculation(id: string, actorId: string): Promise<boolean> {
  const existing = await loadSourcingCalculations();
  const next = existing.filter((c) => c.id !== id);
  if (next.length === existing.length) return false;
  await saveSourcingCalculationsDoc(next, actorId);
  return true;
}
