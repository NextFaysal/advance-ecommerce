/**
 * Admin customer CRM notes — /api/v1/admin/customers/[id]/notes
 * CRM W3: notes live in the CustomerNote TABLE (pinned first,
 * edit/delete/pin, author snapshot). Legacy Setting-JSON notes are
 * lazily imported on first read via src/customers/crm.
 * Gates: GET customers.view; POST/PATCH/DELETE customers.edit.
 * Every write is audit-logged.
 */
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "@/lib/audit";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";
import {
  appendCustomerNote,
  deleteCustomerNote,
  loadCustomerNotes,
  updateCustomerNote,
} from "@/customers/crm";

async function customerExists(id: string): Promise<boolean> {
  const customer = await prisma.customer.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });
  return customer !== null;
}

function auditNote(
  req: Request,
  actorId: string,
  action: string,
  customerId: string,
  noteId: string,
) {
  return writeAudit({
    actorId,
    action,
    entityType: "Customer",
    entityId: customerId,
    afterJson: { noteId },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  }).catch(() => null);
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.view");
  if ("error" in auth) return auth.error;
  if (!(await customerExists(params.id))) {
    return adminErr("NOT_FOUND", "Customer not found.", 404);
  }
  try {
    const notes = await loadCustomerNotes(params.id);
    return Response.json({ data: { notes }, meta: { db: "PRISMA", source: "DATABASE" } });
  } catch {
    return adminErr("DB_NOT_READY", "Notes need a working database.", 503);
  }
}

const createSchema = z.object({ text: z.string().trim().min(1).max(2000) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "Note text is required (max 2000 chars).", 400);
  }
  if (!(await customerExists(params.id))) {
    return adminErr("NOT_FOUND", "Customer not found.", 404);
  }
  try {
    const note = await appendCustomerNote({
      customerId: params.id,
      authorId: auth.session.user.id,
      authorName: auth.session.user.name ?? "",
      text: parsed.data.text,
    });
    await auditNote(req, auth.session.user.id, "customer.note_add", params.id, note.id);
    const notes = await loadCustomerNotes(params.id);
    return Response.json({ data: { note, notes } }, { status: 201 });
  } catch {
    return adminErr("DB_NOT_READY", "Note could not be saved — database unavailable.", 503);
  }
}

const patchSchema = z.object({
  noteId: z.string().min(1),
  text: z.string().trim().min(1).max(2000).optional(),
  pinned: z.boolean().optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || (parsed.data.text === undefined && parsed.data.pinned === undefined)) {
    return adminErr("VALIDATION_ERROR", "noteId plus text and/or pinned is required.", 400);
  }
  if (!(await customerExists(params.id))) {
    return adminErr("NOT_FOUND", "Customer not found.", 404);
  }
  try {
    const note = await updateCustomerNote({
      customerId: params.id,
      noteId: parsed.data.noteId,
      text: parsed.data.text,
      pinned: parsed.data.pinned,
    });
    if (!note) return adminErr("NOT_FOUND", "Note not found.", 404);
    await auditNote(
      req,
      auth.session.user.id,
      parsed.data.pinned !== undefined && parsed.data.text === undefined
        ? note.pinned
          ? "customer.note_pin"
          : "customer.note_unpin"
        : "customer.note_edit",
      params.id,
      note.id,
    );
    const notes = await loadCustomerNotes(params.id);
    return Response.json({ data: { note, notes } });
  } catch {
    return adminErr("DB_NOT_READY", "Note could not be updated — database unavailable.", 503);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;
  const noteId = new URL(req.url).searchParams.get("noteId") ?? "";
  if (!noteId) return adminErr("VALIDATION_ERROR", "noteId query parameter is required.", 400);
  if (!(await customerExists(params.id))) {
    return adminErr("NOT_FOUND", "Customer not found.", 404);
  }
  try {
    const deleted = await deleteCustomerNote({ customerId: params.id, noteId });
    if (!deleted) return adminErr("NOT_FOUND", "Note not found.", 404);
    await auditNote(req, auth.session.user.id, "customer.note_delete", params.id, noteId);
    const notes = await loadCustomerNotes(params.id);
    return Response.json({ data: { notes } });
  } catch {
    return adminErr("DB_NOT_READY", "Note could not be deleted — database unavailable.", 503);
  }
}
