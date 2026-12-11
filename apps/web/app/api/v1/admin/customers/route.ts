/**
 * Admin customers API — /api/v1/admin/customers
 * GET: list/filter (CRM W2: server search name/phone/email/tag +
 * tag/blocked/hasOrders/created-range/min-spend/district filters,
 * paginated max 100). Phone masked by default (phoneForViewer);
 * full phone only with customers.view_full_phone, audited.
 * POST: create a customer manually (customers.edit) — phone
 * normalized +8801…, uniqueness 409 with the existing customer id,
 * referral code minted like every other create path, audited.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { hasPermission, phoneForViewer } from "@/lib/rbac";
import { logPhoneAccessBatch, writeAudit } from "@/lib/audit";
import { listCustomers } from "@/orders/repository";
import { createCustomerWithReferralCode } from "@/loyalty/referral-code";
import {
  filtersFromSearchParams,
  normalizeTags,
  parseBirthDate,
  requestMeta,
} from "@/customers/admin-core";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  const auth = await requireCustomerAdmin("customers.view");
  if ("error" in auth) return auth.error;
  const session = auth.session;

  const url = new URL(req.url);
  const parsed = listQuerySchema.safeParse({
    page: url.searchParams.get("page") ?? undefined,
    pageSize: url.searchParams.get("pageSize") ?? undefined,
  });
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "List query invalid.", 400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const q = parsed.data;
  const { rows, total } = await listCustomers({
    ...filtersFromSearchParams(url.searchParams),
    page: q.page,
    pageSize: q.pageSize,
  });
  const canSeeFullPhone = hasPermission(session.user.permissions, "customers.view_full_phone");
  const pageRows = rows.map((c) => ({
    ...c,
    phone: phoneForViewer(c.phone, session.user.permissions) ?? "",
  }));
  if (canSeeFullPhone && pageRows.length > 0) {
    await logPhoneAccessBatch({
      actorId: session.user.id,
      customerIds: rows.map((c) => c.id),
      reason: "Admin customer list view (full phone permission)",
      ...requestMeta(req),
    });
  }
  return NextResponse.json({
    data: pageRows,
    meta: { total, page: q.page, pageSize: q.pageSize, db: "PRISMA", source: "DATABASE", phonesMasked: !canSeeFullPhone },
  });
}

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().min(1),
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  tags: z.array(z.string().max(40)).max(30).optional(),
  birthDate: z.string().nullable().optional(),
});

export async function POST(req: Request) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;
  const session = auth.session;

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "Body must be { name, phone, email?, tags?, birthDate? }.", 400,
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const phone = normalizeBdPhone(parsed.data.phone);
  if (phone === null) {
    return adminErr("INVALID_PHONE", "Enter a valid Bangladeshi mobile number (01XXXXXXXXX).", 400);
  }
  let birthDate: Date | null = null;
  if (parsed.data.birthDate !== undefined) {
    const bd = parseBirthDate(parsed.data.birthDate);
    if ("error" in bd) return adminErr("VALIDATION_ERROR", bd.error, 400);
    birthDate = bd.date;
  }
  const existing = await prisma.customer.findUnique({
    where: { phone },
    select: { id: true, deletedAt: true },
  });
  if (existing) {
    return adminErr(
      "PHONE_EXISTS",
      existing.deletedAt
        ? "This phone belongs to a deleted/anonymised customer record."
        : "A customer with this phone already exists.",
      409,
      { existingCustomerId: existing.id },
    );
  }
  const created = await createCustomerWithReferralCode(
    {
      name: parsed.data.name,
      phone,
      email: parsed.data.email ? parsed.data.email : null,
      tags: normalizeTags(parsed.data.tags),
      birthDate,
    },
    (data) =>
      prisma.customer.create({
        data,
        select: { id: true, name: true, phone: true, email: true, tags: true, birthDate: true, createdAt: true },
      }),
  );
  await writeAudit({
    actorId: session.user.id,
    action: "customer.create",
    entityType: "Customer",
    entityId: created.id,
    afterJson: {
      name: created.name,
      phone: phoneForViewer(created.phone, []) ?? "",
      email: created.email,
      tags: created.tags,
      source: "admin",
    },
    ...requestMeta(req),
  });
  return NextResponse.json(
    {
      data: {
        ...created,
        phone: phoneForViewer(created.phone, session.user.permissions) ?? "",
        birthDate: created.birthDate?.toISOString().slice(0, 10) ?? null,
      },
    },
    { status: 201 },
  );
}
