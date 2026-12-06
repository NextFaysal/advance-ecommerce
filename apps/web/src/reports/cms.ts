// CMS service — Step 29 (page/blog CRUD, menu, SEO/redirect).
// DB-backed (Prisma): kind "page" -> CmsPage table, kind "post" ->
// CmsPost table; slug renames record an SeoRedirect row; deletes are
// soft (deletedAt). scheduledAt IS persisted (column added in
// migration 20261031150000_cms_scheduled_at): it is kept while the
// status is SCHEDULED and cleared when the row leaves SCHEDULED —
// published manually or back to draft — mirroring the publishedAt
// lifecycle; the worker's cms-scheduled-publish sweep
// (src/cms/scheduled-publish.ts) flips due rows to PUBLISHED.
// Contract note — seo.canonical IS persisted (canonicalUrl column,
// migration 20261206_seo_cms_canonical): the blog post page and the
// public CMS pages route render it as alternates.canonical when set.
// CmsPage has no category/tags columns, so pages read back with
// tags: [] and no category (posts persist both).
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";

export const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be lowercase kebab-case");
export const seoSchema = z.object({
  title: z.string().max(200).default(""),
  description: z.string().max(500).default(""),
  canonical: z.string().optional(),
});
export const pageInputSchema = z.object({
  kind: z.enum(["page", "post"]),
  slug: slugSchema,
  titleBn: z.string().min(1),
  titleEn: z.string().min(1),
  bodyBn: z.string().default(""),
  bodyEn: z.string().default(""),
  status: z.enum(["draft", "published", "scheduled"]),
  scheduledAt: z.string().nullable().default(null),
  category: z.string().optional(),
  tags: z.array(z.string()).default([]),
  seo: seoSchema.default({ title: "", description: "" }),
});
export type PageInput = z.infer<typeof pageInputSchema>;
export interface CmsPage extends PageInput { id: string; createdAt: string; updatedAt: string; }

type CmsKind = PageInput["kind"];
type CmsStatusDb = "DRAFT" | "PUBLISHED" | "SCHEDULED";

const STATUS_TO_DB: Record<PageInput["status"], CmsStatusDb> = {
  draft: "DRAFT",
  published: "PUBLISHED",
  scheduled: "SCHEDULED",
};
const STATUS_FROM_DB: Record<string, PageInput["status"]> = {
  DRAFT: "draft",
  PUBLISHED: "published",
  SCHEDULED: "scheduled",
};

interface CmsRow {
  id: string;
  slug: string;
  titleBn: string;
  titleEn: string | null;
  bodyBn: string;
  bodyEn: string | null;
  status: string;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl?: string | null;
  scheduledAt?: Date | null;
  category?: string | null;
  tags?: string[];
  createdAt: Date;
  updatedAt: Date;
}

function rowToPage(kind: CmsKind, row: CmsRow): CmsPage {
  return {
    id: row.id,
    kind,
    slug: row.slug,
    titleBn: row.titleBn,
    titleEn: row.titleEn ?? "",
    bodyBn: row.bodyBn,
    bodyEn: row.bodyEn ?? "",
    status: STATUS_FROM_DB[row.status] ?? "draft",
    scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
    category: row.category ?? undefined,
    tags: row.tags ?? [],
    seo: {
      title: row.seoTitle ?? "",
      description: row.seoDescription ?? "",
      ...(row.canonicalUrl ? { canonical: row.canonicalUrl } : {}),
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The scheduledAt to persist for an input: the provided time, kept
 * ONLY while the status is SCHEDULED. Any other status clears it
 * (null) — a row published manually or moved back to draft must not
 * carry a stale schedule the sweep could act on later. An absent or
 * unparseable value also stores null: a SCHEDULED row without a time
 * is never due (the sweep's where clause requires scheduledAt <= now).
 */
function scheduledAtFor(input: PageInput): Date | null {
  if (input.status !== "scheduled" || !input.scheduledAt) return null;
  const parsed = new Date(input.scheduledAt);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

export class CmsStore {
  async create(input: PageInput): Promise<CmsPage> {
    const clash = input.kind === "page"
      ? await prisma.cmsPage.findFirst({ where: { slug: input.slug, deletedAt: null } })
      : await prisma.cmsPost.findFirst({ where: { slug: input.slug, deletedAt: null } });
    if (clash) throw new Error("slug_already_exists");
    const status = STATUS_TO_DB[input.status];
    const publishedAt = input.status === "published" ? new Date() : null;
    const scheduledAt = scheduledAtFor(input);
    try {
      if (input.kind === "page") {
        const row = await prisma.cmsPage.create({
          data: {
            slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn || null,
            bodyBn: input.bodyBn, bodyEn: input.bodyEn || null, status,
            seoTitle: input.seo.title || null, seoDescription: input.seo.description || null,
            canonicalUrl: input.seo.canonical || null,
            publishedAt, scheduledAt,
          },
        });
        return rowToPage("page", row);
      }
      const row = await prisma.cmsPost.create({
        data: {
          slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn || null,
          bodyBn: input.bodyBn, bodyEn: input.bodyEn || null, status,
          category: input.category ?? null, tags: input.tags,
          seoTitle: input.seo.title || null, seoDescription: input.seo.description || null,
          canonicalUrl: input.seo.canonical || null,
          publishedAt, scheduledAt,
        },
      });
      return rowToPage("post", row);
    } catch (e) {
      if (isUniqueViolation(e)) throw new Error("slug_already_exists");
      throw e;
    }
  }

  async update(id: string, input: PageInput): Promise<CmsPage> {
    const status = STATUS_TO_DB[input.status];
    // Locate the row in either table (ids are unique across both).
    const pageRow = await prisma.cmsPage.findFirst({ where: { id, deletedAt: null } });
    const existing: { kind: CmsKind; row: CmsRow } | null = pageRow
      ? { kind: "page", row: pageRow }
      : await (async () => {
          const postRow = await prisma.cmsPost.findFirst({ where: { id, deletedAt: null } });
          return postRow ? { kind: "post" as CmsKind, row: postRow as CmsRow } : null;
        })();
    if (!existing) throw new Error("page_not_found");
    if (existing.row.slug !== input.slug) {
      // SEO redirect: the old slug keeps working via the redirect table.
      await prisma.seoRedirect.upsert({
        where: { fromPath: existing.row.slug },
        create: { fromPath: existing.row.slug, toPath: input.slug },
        update: { toPath: input.slug },
      });
    }
    const publishedAt = input.status === "published" ? new Date() : null;
    const scheduledAt = scheduledAtFor(input);
    try {
      if (existing.kind === "page") {
        const row = await prisma.cmsPage.update({
          where: { id },
          data: {
            slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn || null,
            bodyBn: input.bodyBn, bodyEn: input.bodyEn || null, status,
            seoTitle: input.seo.title || null, seoDescription: input.seo.description || null,
            canonicalUrl: input.seo.canonical || null,
            publishedAt, scheduledAt,
          },
        });
        return rowToPage("page", row);
      }
      const row = await prisma.cmsPost.update({
        where: { id },
        data: {
          slug: input.slug, titleBn: input.titleBn, titleEn: input.titleEn || null,
          bodyBn: input.bodyBn, bodyEn: input.bodyEn || null, status,
          category: input.category ?? null, tags: input.tags,
          seoTitle: input.seo.title || null, seoDescription: input.seo.description || null,
          canonicalUrl: input.seo.canonical || null,
          publishedAt, scheduledAt,
        },
      });
      return rowToPage("post", row);
    } catch (e) {
      if (isUniqueViolation(e)) throw new Error("slug_already_exists");
      throw e;
    }
  }

  async get(id: string): Promise<CmsPage | undefined> {
    const pageRow = await prisma.cmsPage.findFirst({ where: { id, deletedAt: null } });
    if (pageRow) return rowToPage("page", pageRow);
    const postRow = await prisma.cmsPost.findFirst({ where: { id, deletedAt: null } });
    return postRow ? rowToPage("post", postRow) : undefined;
  }

  async list(kind?: CmsKind): Promise<CmsPage[]> {
    const out: CmsPage[] = [];
    if (kind !== "post") {
      const rows = await prisma.cmsPage.findMany({ where: { deletedAt: null }, orderBy: { updatedAt: "desc" } });
      out.push(...rows.map((r) => rowToPage("page", r)));
    }
    if (kind !== "page") {
      const rows = await prisma.cmsPost.findMany({ where: { deletedAt: null }, orderBy: { updatedAt: "desc" } });
      out.push(...rows.map((r) => rowToPage("post", r)));
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Soft delete (deletedAt) — the row stays in the DB. */
  async delete(id: string): Promise<boolean> {
    const page = await prisma.cmsPage.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
    if (page.count > 0) return true;
    const post = await prisma.cmsPost.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
    return post.count > 0;
  }

  /**
   * Public read for the /pages/[slug] route (SEO wave, 2026-12-06):
   * only a PUBLISHED, non-deleted page resolves — drafts/scheduled/
   * deleted slugs read exactly like missing ones, same visibility
   * contract as the blog's getPublishedPostBySlug.
   */
  async getPublishedPageBySlug(slug: string): Promise<CmsPage | undefined> {
    const row = await prisma.cmsPage.findFirst({
      where: { slug, status: "PUBLISHED", deletedAt: null },
    });
    return row ? rowToPage("page", row as unknown as CmsRow) : undefined;
  }

  async resolveRedirect(slug: string): Promise<string | null> {
    const row = await prisma.seoRedirect.findUnique({ where: { fromPath: slug } });
    return row?.toPath ?? null;
  }

  /**
   * Path-keyed redirects (SEO wave, 2026-12-06): catalog slug changes
   * record FULL public paths ("/product/<old>" → "/product/<new>",
   * "/category/<old>" → "/category/<new>") in the same SeoRedirect
   * table the CMS slug renames use with bare slugs — the two key
   * shapes never collide (a bare slug contains no "/"). Upsert so a
   * slug renamed twice keeps pointing at the latest target.
   */
  async recordPathRedirect(fromPath: string, toPath: string): Promise<void> {
    if (fromPath === toPath) return;
    await prisma.seoRedirect.upsert({
      where: { fromPath },
      create: { fromPath, toPath },
      update: { toPath },
    });
  }

  async resolvePathRedirect(path: string): Promise<string | null> {
    const row = await prisma.seoRedirect.findUnique({ where: { fromPath: path } });
    return row?.toPath ?? null;
  }

  async listRedirects(): Promise<{ from: string; to: string }[]> {
    const rows = await prisma.seoRedirect.findMany({ orderBy: { createdAt: "asc" } });
    return rows.map((r) => ({ from: r.fromPath, to: r.toPath }));
  }
}
/** Shared DB-backed singleton for the CMS API routes + admin content page. */
export const cmsStore = new CmsStore();

// Legacy menu shape (ordered items, max one level of nesting).
// Menu PERSISTENCE now lives in src/cms/site-content.ts (Setting
// table, cms.* keys — the schema has no Menu model) with the admin
// builder on /admin/content and the storefront reading it live.
// buildMenu below is kept only for API compatibility; nothing renders
// storefront navigation from this module anymore.
export const menuItemSchema = z.object({
  labelBn: z.string().min(1), labelEn: z.string().min(1), href: z.string().min(1),
  children: z.array(z.object({ labelBn: z.string().min(1), labelEn: z.string().min(1), href: z.string().min(1) })).default([]),
});
export type MenuItem = z.infer<typeof menuItemSchema>;
export function buildMenu(items: MenuItem[]): MenuItem[] { return items.map((i) => ({ ...i })); }
