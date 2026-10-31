/**
 * Admin customer direct SMS — POST /api/v1/admin/customers/[id]/sms
 * Wave 2A: staff-composed SMS to one customer, following the
 * abandoned-recovery SMS route pattern (getActiveSmsProvider().send()
 * + writeAudit). The destination number is read from the Customer row
 * server-side — never accepted from the client.
 *
 * Gate note: the abandoned SMS route gates on orders.view (a view
 * permission on a money-spending send — flagged in the doc-36
 * review). This route deliberately does NOT copy that: sending SMS
 * spends money, so it is gated on customers.edit, a non-view
 * permission. When no SMS provider is configured in Settings the
 * resolver returns the labelled sandbox simulator and the response
 * status says so — nothing is faked as sent.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { getActiveSmsProvider } from "@/integrations/sms-resolver";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

async function requireAdmin(permission: PermissionKey) {
  const token = cookies().get("admin_session")?.value;
  if (!token) return { error: err("UNAUTHENTICATED", "Admin login required.", 401) };
  try {
    const session = await validateSessionToken(token);
    if (!session) return { error: err("UNAUTHENTICATED", "Session expired or revoked.", 401) };
    requirePermission(session.user.permissions, permission);
    return { session };
  } catch (e) {
    if (e instanceof RbacError) return { error: err("FORBIDDEN", e.message, 403) };
    return { error: err("DB_NOT_READY", "Session check needs a working database.", 503) };
  }
}

const bodySchema = z.object({ message: z.string().trim().min(1).max(1000) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("VALIDATION_ERROR", "Message is required (max 1000 chars).", 400);

  const customer = await prisma.customer.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { phone: true, blocked: true },
  });
  if (!customer) return err("NOT_FOUND", "Customer not found.", 404);

  try {
    const smsProvider = getActiveSmsProvider();
    const result = await smsProvider.send({
      toPhone: customer.phone,
      message: parsed.data.message,
      templateKey: "customer_direct",
      orderId: null,
    });
    await writeAudit({
      actorId: auth.session.user.id,
      action: "customer.sms_send",
      entityType: "Customer",
      entityId: params.id,
      afterJson: { messageId: result.messageId, status: result.status, segments: result.segments },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    }).catch(() => null);
    return NextResponse.json({
      data: { messageId: result.messageId, status: result.status, segments: result.segments },
    });
  } catch (e) {
    return err("SMS_SEND_FAILED", e instanceof Error ? e.message : "SMS পাঠাতে সমস্যা হয়েছে।", 500);
  }
}
