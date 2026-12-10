import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MediaImportError, importMediaFromUrl } from "@/media/import-url";
import { writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/import-url — import an external image
// into the library (wave M5). Permission: media.manage. The SERVER
// fetches the URL under an SSRF guard (protocol allowlist, DNS
// resolution checked against private/loopback/link-local ranges on
// every redirect hop, 25 MB cap, image-only) — see
// src/media/import-url.ts. Validation failures answer with the
// SPECIFIC reason (blocked address, not an image, too large, …),
// never a generic failure. The imported asset carries NO renditions
// (the server has no image library); the library's "generate
// missing variants" bulk action fills them in later — the UI says
// so. Audited as media.import.

const importUrlSchema = z.object({
  url: z.string().min(1).max(2048),
  folder: z.string().max(128).nullable().optional(),
});

const STATUS_BY_CODE: Record<MediaImportError["code"], number> = {
  INVALID_URL: 400,
  BLOCKED_URL: 400,
  NOT_IMAGE: 400,
  UNSUPPORTED_IMAGE_TYPE: 400,
  TOO_MANY_REDIRECTS: 400,
  STORAGE_NOT_CONFIGURED: 400,
  TOO_LARGE: 413,
  DNS_FAILED: 502,
  FETCH_FAILED: 502,
  STORAGE_ERROR: 502,
  TIMEOUT: 504,
};

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = importUrlSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Import request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const asset = await importMediaFromUrl({
      url: parsed.data.url,
      folder: parsed.data.folder ?? null,
      uploadedById: session.userId,
    });
    // Audit records the source HOST only — a pasted URL can carry
    // signed query parameters that do not belong in a log.
    let sourceHost: string | null = null;
    try {
      sourceHost = new URL(parsed.data.url).hostname;
    } catch {
      sourceHost = null;
    }
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.import",
      entityId: asset.id,
      afterJson: { sourceHost, filename: asset.filename, folder: asset.folder },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { asset } }, { status: 201 });
  } catch (error) {
    if (error instanceof MediaImportError) {
      return apiError(error.code, error.message, STATUS_BY_CODE[error.code]);
    }
    console.error("Media import failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
