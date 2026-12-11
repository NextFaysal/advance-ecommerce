/**
 * Admin customer detail — /api/v1/admin/customers/[id]
 * GET: customer profile + their orders. Phone masked by default;
 * full phone only with customers.view_full_phone, audited via logPhoneAccess.
 * DB-BACKED via src/orders/repository.getCustomerWithOrders.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@advance-ecommerce/validators";
import { writeAudit } from "@/lib/audit";
import {
  isPlaceholderPhone,
  normalizeTags,
  parseBirthDate,
  requestMeta,
} from "@/customers/admin-core";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission, phoneForViewer, requirePermission, RbacError } from "@/lib/rbac";
import { logPhoneAccess } from "@/lib/audit";
import { getCustomerWithOrders } from "@/orders/repository";
import { getEntityCustomFieldValues } from "@/extensibility/custom-fields-store";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const token = cookies().get("admin_session")?.value;
  if (!token) return err("UNAUTHENTICATED", "Admin login required.", 401);
  let session: Awaited<ReturnType<typeof validateSessionToken>> = null;
  try {
    session = await validateSessionToken(token);
  } catch {
    return err("DB_NOT_READY", "Session check needs a working database (Prisma generate + DB connection).", 503);
  }
  if (!session) return err("UNAUTHENTICATED", "Session expired or revoked.", 401);
  try {
    requirePermission(session.user.permissions, "customers.view");
  } catch (e) {
    if (e instanceof RbacError) return err("FORBIDDEN", e.message, 403);
    throw e;
  }

  const detail = await getCustomerWithOrders(params.id);
  if (!detail) return err("NOT_FOUND", "Customer not found.", 404);
  const { customer } = detail;

  const canSeeFullPhone = hasPermission(session.user.permissions, "customers.view_full_phone");
  if (canSeeFullPhone) {
    await logPhoneAccess({
      actorId: session.user.id,
      customerId: customer.id,
      reason: "Admin customer detail view (full phone permission)",
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
  }
  const orders = detail.orders.map((o) => ({
    ...o,
    customerPhone: phoneForViewer(o.customerPhone, session.user.permissions) ?? "",
  }));
  // ADV-26 (wave 53): merchant custom-field values ride along
  // additively on the customer object — only when values exist.
  const customFields = await getEntityCustomFieldValues("customer", customer.id);
  const birthRow = await prisma.customer.findUnique({
    where: { id: customer.id },
    select: { birthDate: true },
  });
  return NextResponse.json({
    data: {
      customer: {
        ...customer,
        phone: phoneForViewer(customer.phone, session.user.permissions) ?? "",
        birthDate: birthRow?.birthDate?.toISOString().slice(0, 10) ?? null,
        ...(customFields ? { customFields } : {}),
      },
      orders,
    },
    meta: { db: "PRISMA", source: "DATABASE", phonesMasked: !canSeeFullPhone, ordersTotal: detail.totalOrders },
  });
}

/**
 * PATCH — admin edit (CRM W2, customers.edit): name / email /
 * birthDate / tags, and phone change. Phone is normalized and
 * uniqueness-checked (409 with the conflicting customer id).
 * Attaching a real phone to a social placeholder row (g:/fb:) is
 * the normal linking path. A phone change returns a warning:
 * B2B/reseller records join by phone, so changing it can orphan
 * those joins — staff must update them separately. Audited with
 * before/after; phones in the audit are MASKED.
 */
const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().max(254).nullable().optional().or(z.literal("")),
  birthDate: z.string().nullable().optional(),
  tags: z.array(z.string().max(40)).max(30).optional(),
  phone: z.string().min(1).optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;
  const session = auth.session;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "Body must be { name?, email?, birthDate?, tags?, phone? }.", 400,
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const current = await prisma.customer.findFirst({
    where: { id: params.id, deletedAt: null },
  });
  if (!current) return adminErr("NOT_FOUND", "Customer not found.", 404);

  const data: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.email !== undefined) data.email = parsed.data.email ? parsed.data.email : null;
  if (parsed.data.tags !== undefined) data.tags = normalizeTags(parsed.data.tags);
  if (parsed.data.birthDate !== undefined) {
    const bd = parseBirthDate(parsed.data.birthDate);
    if ("error" in bd) return adminErr("VALIDATION_ERROR", bd.error, 400);
    data.birthDate = bd.date;
  }

  let phoneWarning: string | undefined;
  let attachedPlaceholder = false;
  if (parsed.data.phone !== undefined) {
    const phone = normalizeBdPhone(parsed.data.phone);
    if (phone === null) {
      return adminErr("INVALID_PHONE", "Enter a valid Bangladeshi mobile number (01XXXXXXXXX).", 400);
    }
    if (phone !== current.phone) {
      const clash = await prisma.customer.findUnique({
        where: { phone },
        select: { id: true },
      });
      if (clash && clash.id !== current.id) {
        return adminErr("PHONE_EXISTS", "Another customer already uses this phone — merge the duplicates instead.", 409,
          { existingCustomerId: clash.id });
      }
      attachedPlaceholder = isPlaceholderPhone(current.phone);
      data.phone = phone;
      phoneWarning =
        "Phone changed. B2B and reseller records join by phone number and may now be orphaned — update those records to the new number separately.";
    }
  }
  if (Object.keys(data).length === 0) {
    return adminErr("VALIDATION_ERROR", "Nothing to update.", 400);
  }

  const updated = await prisma.customer.update({
    where: { id: current.id },
    data: data as never,
    select: { id: true, name: true, phone: true, email: true, tags: true, birthDate: true, blocked: true },
  });
  await writeAudit({
    actorId: session.user.id,
    action: "customer.update",
    entityType: "Customer",
    entityId: current.id,
    beforeJson: {
      name: current.name,
      email: current.email,
      phone: maskPhone(current.phone),
      tags: current.tags,
      birthDate: current.birthDate?.toISOString().slice(0, 10) ?? null,
    },
    afterJson: {
      name: updated.name,
      email: updated.email,
      phone: maskPhone(updated.phone),
      tags: updated.tags,
      birthDate: updated.birthDate?.toISOString().slice(0, 10) ?? null,
      ...(attachedPlaceholder ? { attachedRealPhoneToSocialAccount: true } : {}),
    },
    ...requestMeta(req),
  });
  return NextResponse.json({
    data: {
      ...updated,
      phone: phoneForViewer(updated.phone, session.user.permissions) ?? "",
      birthDate: updated.birthDate?.toISOString().slice(0, 10) ?? null,
    },
    ...(phoneWarning ? { warning: phoneWarning } : {}),
  });
}
