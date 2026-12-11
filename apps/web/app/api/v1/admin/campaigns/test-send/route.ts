import { NextResponse } from "next/server";
import { z } from "zod";
import { sendSingleMessage } from "@/marketing/bulk-send";
import { campaignError, requireBulkSend } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";
import { normalizeBdPhone } from "@/checkout/validation";

/**
 * Test-send ONE message to the admin's own phone/email
 * (marketing.bulk_send) before a bulk dispatch. Labelled test in
 * the body/subject; no customer consent gate (it is the admin's own
 * address, typed by them) and no unsubscribe footer. Push has no
 * admin-address test (subscriptions belong to customers) — reported
 * honestly instead of faked. The provider result is returned
 * verbatim: not-configured is a failure, never a fake success.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  channel: z.enum(["sms", "email", "whatsapp", "push"]),
  phone: z.string().max(30).nullable().default(null),
  email: z.string().email().max(200).nullable().default(null),
  messageText: z.string().max(4000).default(""),
  templateRef: z.string().max(300).nullable().default(null),
  templateLanguage: z.string().max(10).nullable().default(null),
});

export async function POST(req: Request) {
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid test-send." } },
      { status: 400 },
    );
  }
  const input = parsed.data;
  if (input.channel === "push") {
    return NextResponse.json(
      {
        error: {
          code: "TEST_SEND_UNSUPPORTED",
          message:
            "Push test-send is not possible: subscriptions belong to customers, not the admin. Send to a small consented segment instead.",
        },
      },
      { status: 400 },
    );
  }
  let phone: string | null = null;
  if (input.channel === "sms" || input.channel === "whatsapp") {
    phone = input.phone ? normalizeBdPhone(input.phone) : null;
    if (!phone) {
      return NextResponse.json(
        { error: { code: "INVALID_PHONE", message: "A valid BD mobile number is required." } },
        { status: 400 },
      );
    }
  }
  if (input.channel === "email" && !input.email) {
    return NextResponse.json(
      { error: { code: "INVALID_EMAIL", message: "An email address is required." } },
      { status: 400 },
    );
  }
  const templateRef =
    input.channel === "whatsapp" && input.templateRef
      ? `${input.templateRef.trim()}@${(input.templateLanguage ?? "bn").trim() || "bn"}`
      : input.channel === "email"
        ? `[TEST] ${(input.templateRef ?? "").trim() || "Campaign test"}`
        : (input.templateRef ?? "");
  try {
    const result = await sendSingleMessage({
      channel: input.channel,
      customer: null,
      phone,
      email: input.email,
      messageText:
        input.channel === "whatsapp" && input.templateRef
          ? input.messageText
          : `[TEST] ${input.messageText}`,
      templateRef,
    });
    await writeAudit({
      actorId: auth.userId,
      action: "marketing.campaign.test_send",
      entityType: "Campaign",
      entityId: null,
      afterJson: {
        channel: input.channel,
        ok: result.ok,
        ...(result.ok ? { providerRef: result.providerRef } : { error: result.error }),
      },
    });
    return NextResponse.json({ data: { test: true, result } });
  } catch (error) {
    return campaignError(error);
  }
}
