import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";

// SEO redirect by id (Wave C) — DELETE requires settings.edit,
// matching the create gate in ../route.ts. Hard delete: SeoRedirect
// has no deletedAt column; the row IS the redirect, so removing it
// is the whole operation. The before snapshot goes to the audit log.

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireAdmin("settings.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const before = await prisma.seoRedirect.findUnique({ where: { id: params.id } });
    if (!before) {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Redirect not found." } }, { status: 404 });
    }
    await prisma.seoRedirect.delete({ where: { id: params.id } });
    await writeAudit({
      actorId: guard.userId,
      action: "seo_redirects.delete",
      entityType: "SeoRedirect",
      entityId: params.id,
      beforeJson: { fromPath: before.fromPath, toPath: before.toPath, permanent: before.permanent },
      afterJson: { deleted: true },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { deleted: true, id: params.id }, meta: { persistence: "database" } });
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "SEO redirects need a working database." } },
      { status: 503 },
    );
  }
}
