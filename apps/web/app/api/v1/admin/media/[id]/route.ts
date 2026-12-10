import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import {
  MediaInUseError,
  MediaValidationError,
  softDeleteMediaAssets,
  updateMediaAsset,
  writeMediaAudit,
} from "@/media/service";

// Media Library single-asset routes (wave W1), permission media.manage.
//   PATCH  /api/v1/admin/media/[id] — metadata update (media.update audit)
//   DELETE /api/v1/admin/media/[id] — SOFT delete (media.delete audit);
//          the row lands in the trash — restore and permanent delete
//          (which removes the storage objects too) live in the
//          restore / permanent-delete routes (wave M3).

const patchVariantSchema = z.object({
  key: z.string().min(1).max(512),
  url: z.string().min(1).max(2048),
  width: z.number().int().positive(),
});

const patchSchema = z.object({
  altText: z.string().max(500).nullable().optional(),
  title: z.string().max(500).nullable().optional(),
  caption: z.string().max(1000).nullable().optional(),
  folder: z.string().max(128).nullable().optional(),
  // Focal point (wave M1): 0..1 fractions of width/height, null clears.
  focalX: z.number().min(0).max(1).nullable().optional(),
  focalY: z.number().min(0).max(1).nullable().optional(),
  // Rendition merge (wave M2): provided kinds replace those kinds;
  // the service validates key/URL ownership fail-closed.
  variants: z
    .object({
      thumb: patchVariantSchema.optional(),
      medium: patchVariantSchema.optional(),
      large: patchVariantSchema.optional(),
    })
    .optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Media update request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const asset = await updateMediaAsset(params.id, parsed.data);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.update",
      entityId: asset.id,
      afterJson: { ...parsed.data },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { asset } }, { status: 200 });
  } catch (error) {
    if (error instanceof MediaValidationError) {
      return apiError("VALIDATION_ERROR", error.message, 400);
    }
    if (error instanceof Error && error.message.includes("not found")) {
      return apiError("NOT_FOUND", error.message, 404);
    }
    console.error("Media update failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  try {
    const deleted = await softDeleteMediaAssets([params.id]);
    if (deleted === 0) return apiError("NOT_FOUND", "Media asset not found", 404);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.delete",
      entityId: params.id,
      afterJson: { ids: [params.id], deleted },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { deleted } }, { status: 200 });
  } catch (error) {
    if (error instanceof MediaInUseError) {
      // Wave M4: the asset is still referenced somewhere — refuse
      // with the usage counts so the admin can unlink it first.
      return NextResponse.json(
        {
          error: {
            code: error.code,
            message: error.message,
            details: { blocked: error.blocked },
          },
        },
        { status: 409 },
      );
    }
    console.error("Media delete failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
