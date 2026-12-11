/**
 * Marketing consent preferences — /api/v1/public/account/consent
 * (CRM W4). GET: the logged-in customer's per-channel opt-ins.
 * PUT: { sms?, email?, whatsapp?, push? } partial update, source
 * "account". Default is OFF on every channel; transactional order
 * messages are never gated by these flags.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { errorResponse, requireCustomer, unauthorized } from "@/customer-auth/http";
import {
  CONSENT_CHANNELS,
  consentStateOf,
  setConsents,
  type ConsentState,
} from "@/customers/consent";

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const row = await prisma.customer.findUnique({
    where: { id: customer.id },
    select: {
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      marketingConsentPush: true,
      consentUpdatedAt: true,
      consentSource: true,
    },
  });
  if (!row) return unauthorized();
  return NextResponse.json({
    data: {
      consent: consentStateOf(row),
      consentUpdatedAt: row.consentUpdatedAt?.toISOString() ?? null,
      consentSource: row.consentSource,
    },
  });
}

export async function PUT(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const body: unknown = await req.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return errorResponse("VALIDATION_ERROR", "পছন্দগুলো সঠিক নয়।", 400);
  }
  const raw = body as Record<string, unknown>;
  const patch: Partial<ConsentState> = {};
  for (const channel of CONSENT_CHANNELS) {
    if (raw[channel] !== undefined) {
      if (typeof raw[channel] !== "boolean") {
        return errorResponse("VALIDATION_ERROR", "পছন্দগুলো সঠিক নয়।", 400);
      }
      patch[channel] = raw[channel] as boolean;
    }
  }
  if (Object.keys(patch).length === 0) {
    return errorResponse("VALIDATION_ERROR", "কোনো পরিবর্তন দেওয়া হয়নি।", 400);
  }
  const state = await setConsents(customer.id, patch, "account");
  if (state === null) return unauthorized();
  // Keep the newsletter list in step when email consent flips here.
  if (patch.email !== undefined && customer.email) {
    await prisma.newsletterSubscriber
      .updateMany({
        where: { email: customer.email.trim().toLowerCase() },
        data: patch.email
          ? { status: "subscribed", unsubscribedAt: null, customerId: customer.id }
          : { status: "unsubscribed", unsubscribedAt: new Date() },
      })
      .catch(() => undefined);
  }
  return NextResponse.json({ data: { consent: state } });
}
