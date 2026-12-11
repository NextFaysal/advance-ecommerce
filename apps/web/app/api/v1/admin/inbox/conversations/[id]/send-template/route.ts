import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import {
  WaTemplateError,
  resolveLastInboundAtDb,
  sendWaTemplateMessage,
} from "@/inbox/templates";

// Send an APPROVED WhatsApp template to a conversation — W4. This is
// the only way to message a WhatsApp customer outside Meta's 24h
// window (free-form text gets error 131047 there).
// Guard: customers.edit + module.f_commerce (OFF -> 403 FEATURE_LOCKED).
//
// Body: {templateName, language? (default "bn"), variables?: string[]}
// - Non-WhatsApp conversation -> 422 NOT_WHATSAPP.
// - Unknown template -> 404 TEMPLATE_NOT_FOUND; not APPROVED -> 409
//   TEMPLATE_NOT_APPROVED; wrong variable count -> 422.
// - Channel unconfigured -> 409 NOT_CONFIGURED (missing KEY names).
//   Unlike free-form replies there is no "queued" outcome: a template
//   either goes to Meta or honestly does not.
// - Provider reject -> 502 with Meta's own message, nothing persisted.
// - Success -> OUTBOUND kind=TEMPLATE row (deliveryStatus SENT,
//   metaJson {templateName, language, variables}) + meta.within24h;
//   inside the window meta.windowWarning notes free-form text would
//   have worked (templates are billed per conversation by Meta).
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

const sendTemplateSchema = z.object({
  templateName: z.string().min(1).max(512),
  language: z.string().min(2).max(10).optional(),
  variables: z.array(z.string().max(1000)).max(20).optional(),
});

const ERROR_STATUS: Record<string, number> = {
  NOT_WHATSAPP: 422,
  TEMPLATE_NOT_FOUND: 404,
  TEMPLATE_NOT_APPROVED: 409,
  INVALID_VARIABLES: 422,
  NOT_CONFIGURED: 409,
  PERSIST_FAILED: 500,
};

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = sendTemplateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message: "Expected {templateName, language?, variables?: string[]}.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }

  let conversation;
  try {
    conversation = await prisma.inboxConversation.findUnique({
      where: { id: params.id },
      select: { id: true, channel: true, externalThreadId: true, lastInboundAt: true },
    });
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }
  if (!conversation) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Conversation not found." } },
      { status: 404 },
    );
  }

  try {
    const outcome = await sendWaTemplateMessage({
      conversation: {
        ...conversation,
        lastInboundAt: await resolveLastInboundAtDb(conversation.id, conversation.lastInboundAt),
      },
      templateName: parsed.data.templateName,
      language: parsed.data.language,
      variables: parsed.data.variables ?? [],
    });
    return NextResponse.json({
      data: {
        status: "sent",
        message: outcome.message,
        platformMessageId: outcome.platformMessageId,
      },
      meta: {
        persistence: "database",
        module: "module.f_commerce",
        channelsLive: true,
        within24h: outcome.within24h,
        windowExpiresAt: outcome.windowExpiresAt,
        ...(outcome.within24h
          ? {
              windowWarning:
                "Customer is inside the 24h window — free-form text would also work and is not billed as a template conversation. / গ্রাহক ২৪ ঘণ্টার উইন্ডোর ভিতরে আছেন — সাধারণ বার্তাও পাঠানো যেত।",
            }
          : {}),
      },
    });
  } catch (err) {
    if (err instanceof WaTemplateError) {
      const status = ERROR_STATUS[err.code] ?? 502;
      return NextResponse.json(
        {
          error: {
            code: status === 502 ? "PROVIDER_SEND_FAILED" : err.code,
            message: err.message,
            details: {
              providerCode: err.code,
              ...(err.missingFields ? { missingFields: err.missingFields } : {}),
            },
          },
        },
        { status },
      );
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }
}
