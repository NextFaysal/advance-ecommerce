import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { updateConversationTagsDb } from "@/inbox/store";
import {
  MAX_CONVERSATION_TAGS,
  MAX_TAG_LENGTH,
  normalizeTags,
} from "@/inbox/types";

// Conversation tags — W7 (2026-12-11 inbox programme).
// Guard: module.f_commerce + customers.edit (same write gate as the
// status / follow-up routes).
//
// POST { tags: ["vip", "cod"] }          -> replace the full list
// POST { add: ["vip"], remove: ["cod"] } -> patch (either may be omitted,
//                                           but not both)
// Tags normalize trim + lowercase + dedupe; each tag <= 40 chars and
// a conversation carries at most 20 — over-cap input is a 400, never
// a silent truncation. Empty/whitespace tags are dropped.
// -> { data: { conversationId, tags }, meta }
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

const tagList = z.array(z.string().max(MAX_TAG_LENGTH)).max(100);
const tagsSchema = z
  .object({
    tags: tagList.optional(),
    add: tagList.optional(),
    remove: tagList.optional(),
  })
  .refine(
    (body) =>
      body.tags !== undefined || body.add !== undefined || body.remove !== undefined,
    { message: "Expected {tags:[...]} or {add:[...], remove:[...]}." },
  );

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = tagsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message: `Expected {tags:[...]} or {add:[...], remove:[...]}; each tag <= ${MAX_TAG_LENGTH} chars.`,
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }

  // Over-cap is a client error, not a truncation. Replace/add are
  // pre-checked here; the add-onto-existing ceiling is enforced in
  // updateConversationTagsDb (RangeError -> 400 below).
  if (parsed.data.tags !== undefined) {
    const distinct = new Set(
      parsed.data.tags.map((t) => t.trim().toLowerCase()).filter(Boolean),
    );
    if (distinct.size > MAX_CONVERSATION_TAGS) {
      return NextResponse.json(
        {
          error: {
            code: "TOO_MANY_TAGS",
            message: `A conversation can carry at most ${MAX_CONVERSATION_TAGS} tags.`,
          },
        },
        { status: 400 },
      );
    }
  }
  if (parsed.data.add !== undefined && normalizeTags(parsed.data.add).length > MAX_CONVERSATION_TAGS) {
    return NextResponse.json(
      {
        error: {
          code: "TOO_MANY_TAGS",
          message: `A conversation can carry at most ${MAX_CONVERSATION_TAGS} tags.`,
        },
      },
      { status: 400 },
    );
  }

  let tags: string[] | null;
  try {
    tags = await updateConversationTagsDb(params.id, parsed.data);
  } catch (err) {
    if (err instanceof RangeError) {
      return NextResponse.json(
        {
          error: {
            code: "TOO_MANY_TAGS",
            message: `A conversation can carry at most ${MAX_CONVERSATION_TAGS} tags.`,
          },
        },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }
  if (tags === null) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Conversation not found." } },
      { status: 404 },
    );
  }
  return NextResponse.json({
    data: { conversationId: params.id, tags },
    meta: { persistence: "database", module: "module.f_commerce" },
  });
}
