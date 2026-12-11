/**
 * GET /api/v1/public/account/me — the logged-in customer's public
 * profile (id, name, phone + masked phone, email, member-since) plus
 * their date of birth (schema wave 2) for the birthday-offer feature.
 * 401 when there is no valid customer_session.
 *
 * PATCH — edit own profile (CRM W2): any subset of
 * { name, email, birthDate }. birthDate: "YYYY-MM-DD" or null to
 * clear, stored as UTC midnight (date-only semantics). Email may
 * be cleared with null/""; it is NOT unique (phone is the identity
 * key). Phone change is a separate OTP-proved flow
 * (./phone/request + ./phone/verify). Changes are audit-logged
 * (actor null — the AuditLog actor FK is staff-only).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual } from "@/i18n/public-error";
import { writeAudit } from "@/lib/audit";
import { requestMeta } from "@/customer-auth/http";

function birthDateString(value: Date | null): string | null {
  if (value === null) return null;
  return value.toISOString().slice(0, 10);
}

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const row = await prisma.customer.findUnique({
    where: { id: customer.id },
    select: { birthDate: true },
  });
  return NextResponse.json({
    data: { customer, birthDate: birthDateString(row?.birthDate ?? null) },
    meta: { db: "PRISMA" },
  });
}

const birthDatePatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .nullable()
    .optional()
    .or(z.literal("")),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "তারিখ YYYY-MM-DD আকারে দিন")
    .nullable()
    .optional(),
});

export async function PATCH(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  // Wave L5 (audit 03 F5): this route's messages follow the request
  // locale via the shared public-error convention.
  const locale = await getRequestLocale();
  const parsed = birthDatePatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_INPUT",
          message: pickBilingual(locale, {
            bn: "নাম, ইমেইল বা জন্মতারিখ (YYYY-MM-DD) সঠিকভাবে দিন।",
            en: "Enter a valid name, email, or date of birth (YYYY-MM-DD).",
          }),
          details: parsed.error.issues.map((i) => ({
            ...i,
            message:
              i.message === "তারিখ YYYY-MM-DD আকারে দিন"
                ? pickBilingual(locale, {
                    bn: "তারিখ YYYY-MM-DD আকারে দিন",
                    en: "Enter the date in YYYY-MM-DD format.",
                  })
                : i.message,
          })),
        },
      },
      { status: 400 },
    );
  }
  let stored: Date | null = null;
  if (parsed.data.birthDate !== undefined && parsed.data.birthDate !== null) {
    const [y, m, d] = parsed.data.birthDate.split("-").map(Number) as [number, number, number];
    const candidate = new Date(Date.UTC(y, m - 1, d));
    // Reject rollovers (e.g. Feb 30) and absurd values: the stored
    // date must round-trip to the same Y/M/D, not be in the future,
    // and not predate 1900.
    if (
      candidate.getUTCFullYear() !== y ||
      candidate.getUTCMonth() !== m - 1 ||
      candidate.getUTCDate() !== d ||
      candidate.getTime() > Date.now() ||
      y < 1900
    ) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: pickBilingual(locale, {
              bn: "জন্মতারিখটি সঠিক নয়।",
              en: "That date of birth is not valid.",
            }),
          },
        },
        { status: 400 },
      );
    }
    stored = candidate;
  }
  const before = await prisma.customer.findUnique({
    where: { id: customer.id },
    select: { name: true, email: true, birthDate: true },
  });
  const data: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.email !== undefined) data.email = parsed.data.email ? parsed.data.email : null;
  if (parsed.data.birthDate !== undefined) data.birthDate = stored;
  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_INPUT",
          message: pickBilingual(locale, {
            bn: "পরিবর্তন করার মতো কিছু পাঠানো হয়নি।",
            en: "Nothing to update was sent.",
          }),
        },
      },
      { status: 400 },
    );
  }
  const updated = await prisma.customer.update({
    where: { id: customer.id },
    data: data as never,
    select: { name: true, email: true, birthDate: true },
  });
  const meta = requestMeta(req);
  await writeAudit({
    actorId: null,
    action: "customer.profile_updated",
    entityType: "Customer",
    entityId: customer.id,
    beforeJson: {
      name: before?.name ?? null,
      email: before?.email ?? null,
      birthDate: birthDateString(before?.birthDate ?? null),
    },
    afterJson: {
      name: updated.name,
      email: updated.email,
      birthDate: birthDateString(updated.birthDate),
      source: "account",
    },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return NextResponse.json({
    data: {
      name: updated.name,
      email: updated.email,
      birthDate: birthDateString(updated.birthDate),
    },
    meta: { db: "PRISMA" },
  });
}

export function POST() {
  return methodNotAllowed();
}
