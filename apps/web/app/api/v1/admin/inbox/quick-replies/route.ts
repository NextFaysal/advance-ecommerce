import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import {
  createQuickReply,
  deleteQuickReply,
  listQuickReplies,
  updateQuickReply,
} from "@/inbox/automation";
import { loadShippingRates } from "@/checkout/shipping";

// Editable inbox quick replies (W5) — replaces the composer's
// hardcoded templates (audit gap 11: the delivery reply baked in
// 60/120 regardless of the store's real shipping Settings).
//
// Contract for the inbox UI:
//   GET    ?all=1        list (default: active only, composer-ready;
//                        ?all=1 includes inactive for the editor).
//                        Each row carries bodyBn/bodyEn (stored, may
//                        contain {{insideDhaka}}/{{outsideDhaka}})
//                        AND resolvedBodyBn/resolvedBodyEn with the
//                        placeholders resolved server-side from the
//                        live shipping Settings — composer inserts the
//                        resolved body; editor edits the stored body.
//                        First list on an empty table seeds defaults.
//   POST   {titleBn,titleEn,bodyBn,bodyEn,sortOrder?,isActive?} -> 201
//   PATCH  {id, ...partial}                                     -> 200
//   DELETE ?id=<id>                                             -> 200
// RBAC: list customers.view, writes customers.edit. Flag:
// module.f_commerce OFF -> 403 FEATURE_LOCKED on every verb.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।" } },
    { status: 403 },
  );
}

function dbNotReady() {
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
    { status: 503 },
  );
}

function invalid(message: string) {
  return NextResponse.json(
    { error: { code: "INVALID_BODY", message } },
    { status: 400 },
  );
}

const quickReplySchema = z.object({
  titleBn: z.string().trim().min(1).max(120),
  titleEn: z.string().trim().min(1).max(120),
  bodyBn: z.string().trim().min(1).max(4000),
  bodyEn: z.string().trim().min(1).max(4000),
  sortOrder: z.number().int().min(-1000).max(1000).optional(),
  isActive: z.boolean().optional(),
});

const patchSchema = quickReplySchema.partial().extend({
  id: z.string().min(1),
});

export async function GET(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const includeInactive = new URL(req.url).searchParams.get("all") === "1";
  try {
    const [quickReplies, rates] = await Promise.all([
      listQuickReplies({ includeInactive }),
      loadShippingRates(),
    ]);
    return NextResponse.json({
      data: { quickReplies },
      meta: {
        persistence: "database",
        module: "module.f_commerce",
        placeholders: ["{{insideDhaka}}", "{{outsideDhaka}}"],
        deliveryRatesPoisha: {
          insideDhaka: rates.insideDhakaPoisha,
          outsideDhaka: rates.outsideDhakaPoisha,
        },
      },
    });
  } catch {
    return dbNotReady();
  }
}

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const parsed = quickReplySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return invalid("titleBn, titleEn, bodyBn and bodyEn are required (titles max 120 chars, bodies max 4000).");
  }
  try {
    const quickReply = await createQuickReply(parsed.data);
    return NextResponse.json(
      { data: { quickReply }, meta: { persistence: "database", module: "module.f_commerce" } },
      { status: 201 },
    );
  } catch {
    return dbNotReady();
  }
}

export async function PATCH(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalid("A quick reply id and valid fields are required.");
  const { id, ...patch } = parsed.data;
  if (Object.keys(patch).length === 0) return invalid("Nothing to update.");
  try {
    const quickReply = await updateQuickReply(id, patch);
    if (!quickReply) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Quick reply not found." } },
        { status: 404 },
      );
    }
    return NextResponse.json({
      data: { quickReply },
      meta: { persistence: "database", module: "module.f_commerce" },
    });
  } catch {
    return dbNotReady();
  }
}

export async function DELETE(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return invalid("Query parameter id is required.");
  try {
    const deleted = await deleteQuickReply(id);
    if (!deleted) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Quick reply not found." } },
        { status: 404 },
      );
    }
    return NextResponse.json({
      data: { deleted: true, id },
      meta: { persistence: "database", module: "module.f_commerce" },
    });
  } catch {
    return dbNotReady();
  }
}
