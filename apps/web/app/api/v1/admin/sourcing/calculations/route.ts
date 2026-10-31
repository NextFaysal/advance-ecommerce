import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { featureFlags } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { computeLandedCost, type LandedInputs } from "@/sourcing/landed";
import {
  appendSourcingCalculation,
  deleteSourcingCalculation,
  loadSourcingCalculations,
} from "@/sourcing/history";

// Landed-cost calculation history — Wave 4C (doc 36, item A18).
//   GET    — the saved calculations, newest first.
//   POST   — run the calculator SERVER-SIDE from the posted inputs and
//            persist the computed breakdown (a client-supplied
//            breakdown is never trusted). Body:
//            { label, supplier?, currency?, inputs: LandedInputs }.
//   DELETE — remove one saved calculation (?id=<calculationId>).
// Persistence is the Setting doc store `sourcing.calculations`
// (src/sourcing/history.ts) — a Setting document, not a dedicated
// table; the response meta says so.
// Gates mirror the other sourcing routes: products.create permission
// + the module.sourcing feature flag.

async function guardSourcing() {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "products.create")) {
    return apiError("FORBIDDEN", "Missing permission: products.create", 403);
  }
  await ensureDbFeatureFlags().catch(() => {});
  if (!featureFlags.isFeatureEnabled("module.sourcing")) {
    return apiError("FEATURE_LOCKED", "সোর্সিং মডিউল বন্ধ আছে (module.sourcing OFF) — Admin > Settings > Feature Flags থেকে চালু করুন।", 403);
  }
  return session;
}

const postBodySchema = z.object({
  label: z.string().trim().min(1).max(200),
  supplier: z.string().trim().max(200).default(""),
  currency: z.string().trim().min(1).max(8).default("USD"),
  inputs: z.object({
    unitPriceForeign: z.string().max(32),
    rateTaka: z.string().max(32),
    quantity: z.number().int().min(1).max(10_000_000),
    shippingForeign: z.string().max(32),
    dutyPercent: z.string().max(32),
    localTransportTaka: z.string().max(32),
  }),
});

export async function GET() {
  const session = await guardSourcing();
  if (session instanceof NextResponse) return session;
  const calculations = await loadSourcingCalculations();
  return NextResponse.json({
    data: calculations,
    meta: { persistence: "setting-doc", docKey: "sourcing.calculations", count: calculations.length },
  });
}

export async function POST(req: Request) {
  const session = await guardSourcing();
  if (session instanceof NextResponse) return session;
  const body = await req.json().catch(() => ({}));
  const parsed = postBodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "হিসাবের তথ্য সঠিক নয় — লেবেল ও সব ইনপুট দিন।", 400);
  }
  const inputs: LandedInputs = parsed.data.inputs;
  const result = computeLandedCost(inputs);
  if (!result.ok) {
    return apiError("VALIDATION_ERROR", result.messageBn, 400);
  }
  try {
    const entry = await appendSourcingCalculation({
      label: parsed.data.label,
      supplier: parsed.data.supplier,
      currency: parsed.data.currency,
      inputs,
      breakdown: result.breakdown,
      margins: result.margins,
      createdBy: session.userId,
    });
    return NextResponse.json(
      { data: entry, meta: { persistence: "setting-doc", docKey: "sourcing.calculations" } },
      { status: 201 },
    );
  } catch {
    return apiError("PERSISTENCE_FAILED", "হিসাবটি সেভ করা যায়নি — আবার চেষ্টা করুন।", 503);
  }
}

export async function DELETE(req: Request) {
  const session = await guardSourcing();
  if (session instanceof NextResponse) return session;
  const id = new URL(req.url).searchParams.get("id")?.trim() ?? "";
  if (id === "") {
    return apiError("VALIDATION_ERROR", "মুছতে হিসাবের id দিন (?id=)।", 400);
  }
  try {
    const removed = await deleteSourcingCalculation(id, session.userId);
    if (!removed) {
      return apiError("NOT_FOUND", "এই হিসাবটি পাওয়া যায়নি (আগেই মোছা হয়েছে হয়তো)।", 404);
    }
    return NextResponse.json({ data: { id, deleted: true } });
  } catch {
    return apiError("PERSISTENCE_FAILED", "হিসাবটি মোছা যায়নি — আবার চেষ্টা করুন।", 503);
  }
}
