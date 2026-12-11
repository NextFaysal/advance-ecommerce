/**
 * Public unsubscribe — /api/v1/public/unsubscribe/[token] (CRM W4).
 * No login: the unguessable per-customer token IS the credential
 * (src/customers/consent.ts ensureUnsubscribeToken). GET returns the
 * current per-channel state for the confirmation page; POST
 * { channel: "all"|"sms"|"email"|"whatsapp"|"push" } opts out.
 * Unknown tokens get a plain 404 with no customer data.
 */
import { NextResponse } from "next/server";
import {
  consentStateOf,
  customerByUnsubscribeToken,
  isConsentChannel,
  optOutByToken,
} from "@/customers/consent";

function notFound() {
  return NextResponse.json(
    { error: { code: "NOT_FOUND", message: "লিংকটি সঠিক নয় বা মেয়াদ শেষ।" } },
    { status: 404 },
  );
}

export async function GET(_req: Request, { params }: { params: { token: string } }) {
  const customer = await customerByUnsubscribeToken(params.token);
  if (!customer) return notFound();
  return NextResponse.json({
    data: { consent: consentStateOf(customer), locale: customer.locale },
  });
}

export async function POST(req: Request, { params }: { params: { token: string } }) {
  const body: unknown = await req.json().catch(() => null);
  const channel =
    typeof body === "object" && body !== null && "channel" in body
      ? (body as { channel: unknown }).channel
      : "all";
  if (channel !== "all" && !isConsentChannel(channel)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "চ্যানেল সঠিক নয়।" } },
      { status: 400 },
    );
  }
  const state = await optOutByToken(params.token, channel);
  if (state === null) return notFound();
  return NextResponse.json({ data: { consent: state, optedOut: channel } });
}
