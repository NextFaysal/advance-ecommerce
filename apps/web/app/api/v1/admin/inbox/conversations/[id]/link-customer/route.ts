import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import {
  MediaProfileError,
  linkCustomerToConversation,
} from "@/inbox/media-profile";

// Link an inbox conversation to a store Customer — W6.
// Guard: customers.edit + module.f_commerce (OFF -> 403 FEATURE_LOCKED).
//
// Body: {customerId} XOR {phone}. Phone matching normalizes the
// BD number (+8801…) server-side and also accepts legacy stored
// spellings; the response carries the MASKED number only
// ({conversationId, customerId, customerName, phoneMasked,
// matchedBy}). Sets InboxConversation.customerId +
// customerPhoneMasked, and fills customerName from the customer
// record only over a placeholder name. Errors: 400 INVALID_BODY /
// INVALID_PHONE, 404 CONVERSATION_NOT_FOUND / CUSTOMER_NOT_FOUND.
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

const linkSchema = z
  .object({
    customerId: z.string().trim().min(1).max(200).optional(),
    phone: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.customerId) !== Boolean(v.phone), {
    message: "Pass exactly one of customerId or phone.",
  });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = linkSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message:
            "Expected exactly one of {customerId} or {phone}. / customerId অথবা phone — যেকোনো একটি দিন।",
        },
      },
      { status: 400 },
    );
  }

  try {
    const result = await linkCustomerToConversation(params.id, parsed.data);
    return NextResponse.json({
      data: result,
      meta: { persistence: "database", module: "module.f_commerce" },
    });
  } catch (err) {
    if (err instanceof MediaProfileError) {
      const status =
        err.code === "CONVERSATION_NOT_FOUND" || err.code === "CUSTOMER_NOT_FOUND"
          ? 404
          : 400;
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status },
      );
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }
}
