import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { bulkUpdateMediaAssets, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/bulk-update — the library's bulk tools
// (wave M5). Permission: media.manage. One call applies any
// combination of:
//   folder          — move every selected asset (null clears it)
//   altTextTemplate — alt text with {filename} / {folder} placeholders
//   rename          — { prefix, start? }: filename becomes
//                     prefix + zero-padded sequence + the original
//                     extension; the title follows. Display metadata
//                     ONLY — storageKey (hence every URL) never moves.
// Audited as media.bulk_update with the request + updated count.

const bulkUpdateSchema = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(100),
    folder: z.string().max(128).nullable().optional(),
    altTextTemplate: z.string().min(1).max(500).optional(),
    rename: z
      .object({
        prefix: z.string().min(1).max(100),
        start: z.number().int().min(0).max(99999).optional(),
      })
      .optional(),
  })
  .refine(
    (body) => body.folder !== undefined || body.altTextTemplate !== undefined || body.rename !== undefined,
    { message: "At least one bulk operation (folder, altTextTemplate or rename) is required." },
  );

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = bulkUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Bulk update request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const result = await bulkUpdateMediaAssets(parsed.data);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.bulk_update",
      afterJson: {
        ids: parsed.data.ids,
        folder: parsed.data.folder,
        altTextTemplate: parsed.data.altTextTemplate,
        rename: parsed.data.rename,
        updated: result.updated,
      },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    console.error("Media bulk update failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
