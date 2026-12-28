import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";
import { LEGAL_PAGE_KEYS, legalPageByKey, type LegalPageKey } from "@/legal/pages";
import { readLegalEditorState } from "@/legal/storefront";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Legal pages editor — Admin → Content → Legal Pages.
// RBAC: content.page (same convention as the CMS Pages + site
// content APIs). Persistence: reserved CmsPage rows (legal-*
// slugs, see src/legal/pages.ts) created on first save via upsert —
// no seeding/migration; a missing row means the storefront renders
// the built-in DRAFT template. Only the five allowlisted page keys
// are accepted; bodies are length-capped and rendered through the
// escaping markdown-subset renderer on the storefront.

const MAX_TITLE = 200;
const MAX_BODY = 50_000;

const putSchema = z.object({
  key: z.enum(LEGAL_PAGE_KEYS as unknown as [LegalPageKey, ...LegalPageKey[]]),
  action: z.enum(["save_draft", "publish", "unpublish", "revert"]),
  titleBn: z.string().max(MAX_TITLE).default(""),
  titleEn: z.string().max(MAX_TITLE).default(""),
  bodyBn: z.string().max(MAX_BODY).default(""),
  bodyEn: z.string().max(MAX_BODY).default(""),
});

export async function GET() {
  const guard = await requireAdmin("content.page");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const pages = await readLegalEditorState();
  return NextResponse.json({ data: { pages }, meta: { persistence: "database" } });
}

export async function PUT(req: Request) {
  revalidateStorefront();
  const guard = await requireAdmin("content.page");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid legal page.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const input = parsed.data;
  const def = legalPageByKey(input.key);
  if (!def) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Unknown legal page." } },
      { status: 400 },
    );
  }

  const existing = await prisma.cmsPage.findUnique({ where: { slug: def.cmsSlug } });
  const beforeStatus = !existing || existing.deletedAt ? "template" : existing.status.toLowerCase();

  if (input.action === "publish" && !input.bodyBn.trim() && !input.bodyEn.trim()) {
    return NextResponse.json(
      {
        error: {
          code: "LEGAL_BODY_REQUIRED",
          message: "Write the page text (Bangla or English) before publishing.",
        },
      },
      { status: 400 },
    );
  }

  let afterStatus: string;
  if (input.action === "revert") {
    // Back to the built-in template: soft-delete the row (same
    // delete semantics as the generic CMS). Idempotent.
    if (existing && !existing.deletedAt) {
      await prisma.cmsPage.update({
        where: { slug: def.cmsSlug },
        data: { deletedAt: new Date(), publishedAt: null, scheduledAt: null },
      });
    }
    afterStatus = "template";
  } else if (input.action === "unpublish") {
    // Keep the saved text as a draft; the template shows again.
    if (existing && !existing.deletedAt) {
      await prisma.cmsPage.update({
        where: { slug: def.cmsSlug },
        data: { status: "DRAFT", publishedAt: null, scheduledAt: null },
      });
    }
    afterStatus = existing && !existing.deletedAt ? "draft" : "template";
  } else {
    const status = input.action === "publish" ? "PUBLISHED" : "DRAFT";
    // titleBn is NOT NULL in the schema: an empty editor title
    // stores the template title (the effective storefront title).
    const titleBn = input.titleBn.trim() || def.template.bn.title;
    const titleEn = input.titleEn.trim() || null;
    const publishedAt = status === "PUBLISHED" ? new Date() : null;
    await prisma.cmsPage.upsert({
      where: { slug: def.cmsSlug },
      create: {
        slug: def.cmsSlug,
        titleBn,
        titleEn,
        bodyBn: input.bodyBn,
        bodyEn: input.bodyEn || null,
        status,
        publishedAt,
      },
      update: {
        titleBn,
        titleEn,
        bodyBn: input.bodyBn,
        bodyEn: input.bodyEn || null,
        status,
        publishedAt,
        scheduledAt: null,
        deletedAt: null,
      },
    });
    afterStatus = status.toLowerCase();
  }

  await writeAudit({
    actorId: guard.userId,
    action: "content.legal_page.update",
    entityType: "CmsPage",
    entityId: def.cmsSlug,
    beforeJson: { status: beforeStatus },
    afterJson: {
      status: afterStatus,
      action: input.action,
      bodyBnLength: input.bodyBn.length,
      bodyEnLength: input.bodyEn.length,
    },
  });

  const pages = await readLegalEditorState();
  return NextResponse.json({ data: { pages }, meta: { persistence: "database" } });
}
