import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MAX_MEDIA_UPLOADS_PER_REQUEST } from "@/catalog/media-server";
import { createMediaUploadTickets, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/upload — presigned direct-upload tickets
// for the Media Library (wave W1). Permission: media.manage.
//
// Same transport contract as products/upload: the file BYTES never
// pass through this route. The client sends file METADATA only
// (originals plus their client-generated thumb/medium/large WebP
// renditions — or, wave M2, a lone rendition against an existing
// original via variantOfKey for variant regeneration), the server
// validates type + size and returns one presigned PUT URL per file;
// the client uploads each file straight to storage, then confirms
// via POST /api/v1/admin/media.
//
// Request  (JSON):
//   {
//     "folder": "banners",                        // optional
//     "files": [
//       { "filename": "hero.webp", "contentType": "image/webp", "sizeBytes": 182340 },
//       { "filename": "hero-thumb.webp", "contentType": "image/webp", "sizeBytes": 9021,
//         "variantOf": "hero.webp", "variant": "thumb" }
//     ]                                            // 1..30 entries; per-kind caps (wave M7):
//                                                  // images <= 5 MB, files <= 25 MB, video <= 200 MB
//   }
// Success 200: { "data": { "uploads": [ PresignedUploadTicket, ... ] } }
// Errors: 401 UNAUTHORIZED / 403 FORBIDDEN / 400 VALIDATION_ERROR /
//         400 INVALID_FILE / 503 STORAGE_NOT_CONFIGURED
const uploadRequestSchema = z.object({
  folder: z.string().max(128).nullable().optional(),
  // Wave M9: "private" mints the batch under the `private/` prefix
  // (the confirmed asset's url becomes the authenticated app route,
  // never a bucket URL). Absent = public, as before.
  visibility: z.enum(["public", "private"]).optional(),
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        contentType: z.string().min(1).max(128),
        sizeBytes: z.number().int().min(0),
        variantOf: z.string().min(1).max(255).nullable().optional(),
        variantOfKey: z.string().min(1).max(512).nullable().optional(),
        variant: z.enum(["thumb", "medium", "large"]).nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_MEDIA_UPLOADS_PER_REQUEST),
});

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = uploadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Upload request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  const result = await createMediaUploadTickets({
    folder: parsed.data.folder ?? null,
    visibility: parsed.data.visibility,
    files: parsed.data.files,
  });
  if (!result.ok) {
    return apiError(
      result.code,
      result.message,
      result.code === "STORAGE_NOT_CONFIGURED" ? 503 : 400,
    );
  }
  await writeMediaAudit({
    actorId: session.userId,
    action: "media.upload",
    afterJson: {
      folder: parsed.data.folder ?? null,
      visibility: parsed.data.visibility ?? "public",
      fileCount: result.uploads.length,
      keys: result.uploads.map((u) => u.key),
    },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  return NextResponse.json({ data: { uploads: result.uploads } }, { status: 200 });
}
