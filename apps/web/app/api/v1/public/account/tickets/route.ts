/**
 * /api/v1/public/account/tickets — the logged-in customer's support
 * tickets (ADV-16b). GET lists ONLY the caller's own tickets; POST
 * creates one (an optional orderId is verified against the caller's
 * own orders in the store — a foreign order is rejected, never
 * silently dropped). Auth: requireCustomer() (customer_session).
 */
import { NextResponse } from "next/server";
import { errorResponse, methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { createTicketSchema } from "@/support/schema";
import { localizeSupportIssues } from "@/support/messages";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual, type BilingualMessage } from "@/i18n/public-error";
import {
  createTicket,
  listTicketsForCustomer,
  TicketOrderNotOwnedError,
} from "@/support/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();

  const tickets = await listTicketsForCustomer(customer.id);
  return NextResponse.json({
    data: { tickets },
    meta: { persistence: "database" },
  });
}

export async function POST(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();

  // Wave L5 (audit 03 F5): this route's messages follow the request
  // locale via the shared public-error convention.
  const locale = await getRequestLocale();
  const msg = (m: BilingualMessage) => pickBilingual(locale, m);

  const limit = await checkRateLimit(`ticket-create:${customer.id}`, 5, 3_600_000);
  if (!limit.allowed) {
    return errorResponse(
      "RATE_LIMITED",
      msg({
        bn: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পর আবার চেষ্টা করুন।",
        en: "Too many attempts — please try again in a little while.",
      }),
      429,
    );
  }

  const parsed = createTicketSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return errorResponse(
      "VALIDATION_ERROR",
      msg({ bn: "বিষয় ও বার্তা সঠিকভাবে লিখুন।", en: "Please write the subject and message correctly." }),
      400,
      localizeSupportIssues(parsed.error.issues, locale),
    );
  }

  try {
    const ticket = await createTicket(customer.id, parsed.data);
    return NextResponse.json(
      { data: { ticket }, meta: { persistence: "database" } },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof TicketOrderNotOwnedError) {
      return errorResponse(
        "ORDER_NOT_OWNED",
        msg({
          bn: "এই অর্ডারটি আপনার অ্যাকাউন্টের নয় — নিজের অর্ডার বেছে নিন।",
          en: "That order doesn't belong to your account — please choose one of your own orders.",
        }),
        400,
      );
    }
    throw error;
  }
}

export function PUT() {
  return methodNotAllowed();
}

export function DELETE() {
  return methodNotAllowed();
}
