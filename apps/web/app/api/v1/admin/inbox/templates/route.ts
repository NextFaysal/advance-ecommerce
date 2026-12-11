import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import {
  WaTemplateError,
  createWaTemplate,
  listDueFollowUpsDb,
  listWaTemplatesDb,
  resolveWaTemplateConfig,
  syncWaTemplatesFromGraph,
} from "@/inbox/templates";

// WhatsApp template registry — W4 (24h-window gap, audit 2026-12-11).
// Guard: module.f_commerce flag (OFF -> 403 FEATURE_LOCKED) +
// customers.view for reads, customers.edit for create/sync (same
// split as the conversation routes).
//
// GET  -> local registry + WABA config state (booleans + missing KEY
//         names only, never values). ?dueFollowUps=1 instead returns
//         conversations whose followUpAt has arrived (the follow-up
//         due list lives here because the per-conversation follow-up
//         route cannot list across conversations).
// POST {action:"create", name, language?, category?, bodyText}
//      -> saves LOCAL, submits to Meta when configured (PENDING on
//         success; stays LOCAL with the honest submission error when
//         Meta rejects or the WABA is unconfigured). Approval is
//         Meta's — this route never reports APPROVED for a new
//         template. 201 either way once the local row exists.
// POST {action:"sync"} -> GET /{waba_id}/message_templates upserted
//         into the registry (the only path to APPROVED/REJECTED).
//         Unconfigured WABA -> 409 NOT_CONFIGURED, never a fake
//         empty success.
function locked() {
  return NextResponse.json(
    {
      error: {
        code: "FEATURE_LOCKED",
        message:
          "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।",
      },
    },
    { status: 403 },
  );
}

function dbNotReady() {
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
    { status: 503 },
  );
}

export async function GET(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const params = new URL(req.url).searchParams;
  try {
    if (params.get("dueFollowUps") === "1") {
      const followUps = await listDueFollowUpsDb();
      return NextResponse.json({
        data: { followUps },
        meta: { persistence: "database", module: "module.f_commerce" },
      });
    }
    const [templates, config] = await Promise.all([
      listWaTemplatesDb(),
      resolveWaTemplateConfig().catch(() => ({
        configured: false,
        missingFields: ["meta.waba_id", "meta.whatsapp_access_token"],
      })),
    ]);
    return NextResponse.json({
      data: {
        templates,
        whatsappBusinessConfigured: config.configured,
        missingFields: config.missingFields,
      },
      meta: { persistence: "database", module: "module.f_commerce" },
    });
  } catch {
    return dbNotReady();
  }
}

const createSchema = z.object({
  action: z.literal("create"),
  name: z.string().min(1).max(512),
  language: z.string().min(2).max(10).optional(),
  category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]).optional(),
  bodyText: z.string().min(1).max(1024),
});

const syncSchema = z.object({ action: z.literal("sync") });

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const body: unknown = await req.json().catch(() => null);

  if (syncSchema.safeParse(body).success) {
    try {
      const result = await syncWaTemplatesFromGraph();
      return NextResponse.json({
        data: {
          status: "synced",
          synced: result.synced,
          skipped: result.skipped,
          templates: result.templates,
        },
        meta: { persistence: "database", module: "module.f_commerce" },
      });
    } catch (err) {
      if (err instanceof WaTemplateError && err.code === "NOT_CONFIGURED") {
        return NextResponse.json(
          {
            error: {
              code: "NOT_CONFIGURED",
              message: err.message,
              details: { missingFields: err.missingFields ?? [] },
            },
          },
          { status: 409 },
        );
      }
      if (err instanceof WaTemplateError) {
        return NextResponse.json(
          { error: { code: "PROVIDER_SYNC_FAILED", message: err.message, details: { providerCode: err.code } } },
          { status: 502 },
        );
      }
      return dbNotReady();
    }
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message:
            'Expected {action:"create", name, language?, category?, bodyText} or {action:"sync"}.',
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }

  try {
    const { template, submission } = await createWaTemplate({
      name: parsed.data.name,
      language: parsed.data.language,
      category: parsed.data.category,
      bodyText: parsed.data.bodyText,
    });
    return NextResponse.json(
      {
        data: { template, submission },
        meta: { persistence: "database", module: "module.f_commerce" },
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof WaTemplateError && err.code === "INVALID_TEMPLATE") {
      return NextResponse.json(
        { error: { code: "INVALID_TEMPLATE", message: err.message } },
        { status: 422 },
      );
    }
    if (err instanceof WaTemplateError && err.code === "TEMPLATE_EXISTS") {
      return NextResponse.json(
        { error: { code: "TEMPLATE_EXISTS", message: err.message } },
        { status: 409 },
      );
    }
    return dbNotReady();
  }
}
