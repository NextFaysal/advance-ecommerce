import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getSetting } from "@/lib/settings";
import {
  AUTO_REPLY_SETTING_KEY,
  DEFAULT_AUTO_REPLY_RULE_TEMPLATES,
  DEFAULT_WORKING_END_HOUR,
  DEFAULT_WORKING_START_HOUR,
  WORKING_END_HOUR_KEY,
  WORKING_START_HOUR_KEY,
  createAutoReplyRule,
  deleteAutoReplyRule,
  listAutoReplyRules,
  updateAutoReplyRule,
} from "@/inbox/automation";

// Auto-reply rules CRUD (W5) — WELCOME / AWAY / KEYWORD rules the
// maybeAutoReply() engine evaluates per inbound message
// (src/inbox/automation.ts). Rules alone do nothing: the master
// Settings toggle f_commerce.auto_reply_enabled (default OFF) and the
// module.f_commerce flag must both be ON before anything is sent.
//
// Contract for the inbox UI:
//   GET    ?all=1   list (default active only). data.rules +
//                   data.templates (starter rules for one-click POST,
//                   never auto-seeded) + meta.settings { enabled,
//                   workingStartHour, workingEndHour } so the editor
//                   can show the master state honestly. Toggling the
//                   master/hours goes through Admin Settings
//                   (f_commerce.* keys), not this route.
//   POST   {kind, keywords?, replyBn, replyEn, channels?,
//           startHour?, endHour?, cooldownHours?, isActive?} -> 201
//           KEYWORD requires >= 1 keyword. channels [] = all.
//           startHour/endHour: AWAY = working-hours override;
//           WELCOME/KEYWORD = only fire inside that Dhaka window.
//           reply bodies may use {{insideDhaka}}/{{outsideDhaka}}.
//   PATCH  {id, ...partial}                                  -> 200
//   DELETE ?id=<id>                                          -> 200
// RBAC: list customers.view, writes customers.edit. Flag OFF -> 403.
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

const hourSchema = z.number().int().min(0).max(23).nullable().optional();

const ruleSchema = z.object({
  kind: z.enum(["WELCOME", "AWAY", "KEYWORD"]),
  keywords: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  replyBn: z.string().trim().min(1).max(4000),
  replyEn: z.string().trim().min(1).max(4000),
  channels: z
    .array(z.enum(["MESSENGER", "INSTAGRAM", "WHATSAPP"]))
    .max(3)
    .optional(),
  startHour: hourSchema,
  endHour: hourSchema,
  cooldownHours: z.number().int().min(0).max(720).optional(),
  isActive: z.boolean().optional(),
});

const patchSchema = ruleSchema.partial().extend({ id: z.string().min(1) });

function keywordError(kind: string | undefined, keywords: string[] | undefined) {
  return kind === "KEYWORD" && (!keywords || keywords.length === 0)
    ? "A KEYWORD rule needs at least one keyword (bn or en)."
    : null;
}

function parseHour(raw: string | null, fallback: number): number {
  const n = raw === null ? NaN : Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? n : fallback;
}

export async function GET(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const includeInactive = new URL(req.url).searchParams.get("all") === "1";
  try {
    const [rules, enabledRaw, startRaw, endRaw] = await Promise.all([
      listAutoReplyRules({ includeInactive }),
      getSetting(AUTO_REPLY_SETTING_KEY).catch(() => null),
      getSetting(WORKING_START_HOUR_KEY).catch(() => null),
      getSetting(WORKING_END_HOUR_KEY).catch(() => null),
    ]);
    return NextResponse.json({
      data: { rules, templates: DEFAULT_AUTO_REPLY_RULE_TEMPLATES },
      meta: {
        persistence: "database",
        module: "module.f_commerce",
        settings: {
          enabled: enabledRaw === "true",
          workingStartHour: parseHour(startRaw, DEFAULT_WORKING_START_HOUR),
          workingEndHour: parseHour(endRaw, DEFAULT_WORKING_END_HOUR),
          timezone: "Asia/Dhaka",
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
  const parsed = ruleSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return invalid("kind (WELCOME|AWAY|KEYWORD), replyBn and replyEn are required; hours 0-23, cooldownHours 0-720.");
  }
  const kwError = keywordError(parsed.data.kind, parsed.data.keywords);
  if (kwError) return invalid(kwError);
  try {
    const rule = await createAutoReplyRule(parsed.data);
    return NextResponse.json(
      { data: { rule }, meta: { persistence: "database", module: "module.f_commerce" } },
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
  if (!parsed.success) return invalid("A rule id and valid fields are required.");
  const { id, ...patch } = parsed.data;
  if (Object.keys(patch).length === 0) return invalid("Nothing to update.");
  const kwError = keywordError(patch.kind, patch.keywords);
  if (kwError) return invalid(kwError);
  try {
    const rule = await updateAutoReplyRule(id, patch);
    if (!rule) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Auto-reply rule not found." } },
        { status: 404 },
      );
    }
    return NextResponse.json({
      data: { rule },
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
    const deleted = await deleteAutoReplyRule(id);
    if (!deleted) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Auto-reply rule not found." } },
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
