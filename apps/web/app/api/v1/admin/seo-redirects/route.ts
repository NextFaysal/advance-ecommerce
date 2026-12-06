import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";

// SEO redirects admin (Wave C) — /api/v1/admin/seo-redirects
//
// SeoRedirect rows are auto-created on slug renames (products,
// categories, CMS pages/posts — see src/reports/cms.ts and the
// catalog update routes) and resolved by the storefront pages.
// Until now there was no admin surface: a stale or wrong redirect
// could only be fixed by direct DB access. This route adds the
// missing list + manual-create surface; [id]/route.ts adds delete.
//
// RBAC: settings-level, matching the SEO settings page this UI lives
// on — GET requires settings.view, POST requires settings.edit.
//
// Schema note: the model carries only `permanent Boolean` (no
// statusCode column). The API speaks statusCode 301/308 and maps
// 301 -> permanent=true, 308 -> permanent=false so a row round-trips
// losslessly through this API; GET derives statusCode back from the
// flag. (The storefront resolver currently issues Next redirect()
// for every row and does not read the flag — recorded behaviour, not
// changed here.)
//
// Validation (POST): fromPath must start with "/", must differ from
// toPath, must not already exist (fromPath is @unique), and toPath
// must not itself be an existing fromPath (chain/loop guard).

const querySchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const createSchema = z.object({
  fromPath: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .refine((v) => v.startsWith("/"), "fromPath must start with /")
    .refine((v) => !/\s/.test(v), "fromPath must not contain whitespace"),
  toPath: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((v) => !/\s/.test(v), "toPath must not contain whitespace"),
  statusCode: z.union([z.literal(301), z.literal(308)]).default(301),
  reason: z.string().trim().max(500).optional(),
});

type RedirectRow = {
  id: string;
  fromPath: string;
  toPath: string;
  permanent: boolean;
  createdAt: Date;
};

function toDto(r: RedirectRow) {
  return {
    id: r.id,
    fromPath: r.fromPath,
    toPath: r.toPath,
    permanent: r.permanent,
    statusCode: r.permanent ? 301 : 308,
    createdAt: r.createdAt.toISOString(),
  };
}

function failure(e: unknown): NextResponse {
  if ((e as { code?: string } | null)?.code === "P2002") {
    return NextResponse.json(
      { error: { code: "DUPLICATE_FROM_PATH", message: "A redirect with this fromPath already exists." } },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "SEO redirects need a working database." } },
    { status: 503 },
  );
}

export async function GET(req: Request) {
  const guard = await requireAdmin("settings.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const url = new URL(req.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams.entries()));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid seo-redirects query.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { q, page, pageSize } = parsed.data;
  const where = q
    ? { OR: [{ fromPath: { contains: q, mode: "insensitive" as const } }, { toPath: { contains: q, mode: "insensitive" as const } }] }
    : {};
  try {
    const [rows, total] = await Promise.all([
      prisma.seoRedirect.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.seoRedirect.count({ where }),
    ]);
    return NextResponse.json({
      data: { redirects: rows.map(toDto), total },
      meta: { page, pageSize, persistence: "database" },
    });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(req: Request) {
  const guard = await requireAdmin("settings.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid redirect.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { fromPath, toPath, statusCode, reason } = parsed.data;
  if (fromPath === toPath) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "fromPath and toPath must differ." } },
      { status: 400 },
    );
  }
  try {
    const [duplicate, loopTarget] = await Promise.all([
      prisma.seoRedirect.findUnique({ where: { fromPath }, select: { id: true } }),
      prisma.seoRedirect.findUnique({ where: { fromPath: toPath }, select: { id: true } }),
    ]);
    if (duplicate) {
      return NextResponse.json(
        { error: { code: "DUPLICATE_FROM_PATH", message: "A redirect with this fromPath already exists." } },
        { status: 409 },
      );
    }
    if (loopTarget) {
      return NextResponse.json(
        {
          error: {
            code: "REDIRECT_LOOP",
            message: "toPath is itself the source of an existing redirect — this would create a redirect chain/loop.",
          },
        },
        { status: 409 },
      );
    }
    const row = await prisma.seoRedirect.create({
      data: { fromPath, toPath, permanent: statusCode === 301 },
    });
    await writeAudit({
      actorId: guard.userId,
      action: "seo_redirects.create",
      entityType: "SeoRedirect",
      entityId: row.id,
      afterJson: { fromPath: row.fromPath, toPath: row.toPath, permanent: row.permanent, statusCode },
      reason,
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { redirect: toDto(row) }, meta: { persistence: "database" } }, { status: 201 });
  } catch (e) {
    return failure(e);
  }
}
