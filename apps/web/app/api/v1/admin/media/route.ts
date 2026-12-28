import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MAX_UPLOADS_PER_REQUEST } from "@/catalog/media";
import {
  MediaValidationError,
  confirmMediaAsset,
  listMediaAssets,
} from "@/media/service";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Media Library collection routes (wave W1).
//   GET  /api/v1/admin/media — list/search assets (media.view);
//        ?trash=1 lists the trash instead (wave M3)
//   POST /api/v1/admin/media — confirm uploaded asset(s) after the
//        client's direct-to-storage PUTs succeed (media.manage)
// Responses use the house envelope: { data: ... } /
// { error: { code, message } }.

export async function GET(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  const params = new URL(req.url).searchParams;
  const pageParam = Number.parseInt(params.get("page") ?? "", 10);
  const pageSizeParam = Number.parseInt(params.get("pageSize") ?? "", 10);
  const visibilityParam = params.get("visibility");
  try {
    const result = await listMediaAssets({
      q: params.get("q"),
      type: params.get("type"),
      folder: params.get("folder"),
      page: Number.isFinite(pageParam) ? pageParam : 1,
      pageSize: Number.isFinite(pageSizeParam) ? pageSizeParam : 24,
      trash: params.get("trash") === "1",
      visibility:
        visibilityParam === "public" || visibilityParam === "private" ? visibilityParam : null,
      // Wave M9: the MediaPicker queries with scope=picker and the
      // service forces public-only results — a private asset can
      // never be picked into a public field, whatever other params
      // the request carries.
      publicOnly: params.get("scope") === "picker",
    });
    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    console.error("Media list failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}

const variantSchema = z.object({
  key: z.string().min(1).max(512),
  url: z.string().min(1).max(2048),
  width: z.number().int().positive(),
});

const confirmAssetSchema = z.object({
  storageKey: z.string().min(1).max(512),
  url: z.string().min(1).max(2048),
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  // Video duration in seconds (wave M7) — client-read metadata.
  durationSeconds: z.number().positive().max(86400).nullable().optional(),
  altText: z.string().max(500).nullable().optional(),
  title: z.string().max(500).nullable().optional(),
  caption: z.string().max(1000).nullable().optional(),
  folder: z.string().max(128).nullable().optional(),
  variants: z
    .object({
      thumb: variantSchema.optional(),
      medium: variantSchema.optional(),
      large: variantSchema.optional(),
    })
    .nullable()
    .optional(),
  hash: z.string().max(64).nullable().optional(),
  // Wave M9: private assets are confirmed against the `private/`
  // prefix and their stored url becomes the app route (service-side).
  visibility: z.enum(["public", "private"]).optional(),
});

const confirmRequestSchema = z.object({
  assets: z.array(confirmAssetSchema).min(1).max(MAX_UPLOADS_PER_REQUEST),
});

export async function POST(req: Request) {
  revalidateStorefront();
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = confirmRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Media confirm request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const assets = [];
    for (const asset of parsed.data.assets) {
      assets.push(await confirmMediaAsset({ ...asset, uploadedById: session.userId }));
    }
    return NextResponse.json({ data: { assets } }, { status: 201 });
  } catch (error) {
    if (error instanceof MediaValidationError) {
      return apiError("VALIDATION_ERROR", error.message, 400);
    }
    console.error("Media confirm failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
