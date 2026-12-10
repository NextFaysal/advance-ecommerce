/**
 * POST /api/v1/public/account/tickets/[id]/reply — the ticket owner
 * replies. The store re-checks ownership in the same flow (a foreign
 * ticket → 404) and moves the ticket back to OPEN, reopening it if
 * staff had closed it.
 */
import { NextResponse } from "next/server";
import { errorResponse, requireCustomer, unauthorized } from "@/customer-auth/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { ticketReplySchema } from "@/support/schema";
import { localizeSupportIssues } from "@/support/messages";
import { replyToTicketAsCustomer } from "@/support/store";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual, type BilingualMessage } from "@/i18n/public-error";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();

  // Wave L5 (audit 03 F5): this route's messages follow the request
  // locale via the shared public-error convention.
  const locale = await getRequestLocale();
  const msg = (m: BilingualMessage) => pickBilingual(locale, m);

  const limit = await checkRateLimit(`ticket-reply:${customer.id}`, 30, 3_600_000);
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

  const parsed = ticketReplySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return errorResponse(
      "VALIDATION_ERROR",
      msg({ bn: "বার্তা লিখুন।", en: "Please write your message." }),
      400,
      localizeSupportIssues(parsed.error.issues, locale),
    );
  }

  const ticket = await replyToTicketAsCustomer(customer.id, params.id, parsed.data.body);
  if (!ticket) {
    return errorResponse(
      "NOT_FOUND",
      msg({ bn: "টিকিটটি পাওয়া যায়নি।", en: "That ticket couldn't be found." }),
      404,
    );
  }

  return NextResponse.json({
    data: { ticket },
    meta: { persistence: "database" },
  });
}
