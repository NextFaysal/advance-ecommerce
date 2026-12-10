/**
 * Server-side resolution for the legal routes + the admin legal
 * editor state.
 *
 * Storefront rule: a PUBLISHED, non-deleted CmsPage row for the
 * reserved slug with a non-empty body wins; a draft/scheduled/
 * missing row (or a published row with both bodies empty) falls
 * back to the built-in DRAFT template. When the visitor's locale
 * body is empty but the other locale's is written, the written one
 * renders (merchant content, no DRAFT badge) rather than showing
 * template text the merchant already replaced.
 */
import type { Metadata } from "next";
import { prisma } from "@advance-ecommerce/db";
import { cmsStore } from "@/reports/cms";
import { getRequestLocale } from "@/i18n/server";
import type { Locale } from "@/i18n/locale";
import {
  LEGAL_CMS_SLUGS,
  LEGAL_PAGES,
  legalPageByKey,
  templateStateFor,
  type LegalEditorPageState,
  type LegalPageDef,
  type LegalPageKey,
  type LegalPageStatus,
} from "./pages";

export interface PublishedLegalPage {
  title: string;
  /** Raw markdown-subset body; render via renderDescriptionHtml. */
  body: string;
  updatedAt: string | null;
}

export async function resolvePublishedLegalPage(
  def: LegalPageDef,
  locale: Locale,
): Promise<PublishedLegalPage | null> {
  const page = await cmsStore.getPublishedPageBySlug(def.cmsSlug).catch(() => undefined);
  if (!page) return null;
  const bodyBn = page.bodyBn?.trim() ?? "";
  const bodyEn = page.bodyEn?.trim() ?? "";
  const body = locale === "en" ? bodyEn || bodyBn : bodyBn || bodyEn;
  if (!body) return null;
  const localeTitle = (locale === "en" ? page.titleEn : page.titleBn)?.trim() ?? "";
  return {
    title: localeTitle || def.template[locale].title,
    body,
    updatedAt: page.updatedAt ?? null,
  };
}

/** Metadata for a legal route: page title (published title when
 *  live, else template title) + the store name from Settings when
 *  set — never a hardcoded platform name. */
export async function legalPageMetadata(key: LegalPageKey): Promise<Metadata> {
  const def = legalPageByKey(key) ?? LEGAL_PAGES[0];
  const locale = await getRequestLocale();
  const published = await resolvePublishedLegalPage(def, locale);
  const title = published?.title ?? def.template[locale].title;
  return {
    // Root layout title template appends "| <store name>" — do not
    // repeat the store name here or it renders twice.
    title,
    description: def.template[locale].description,
  };
}

const STATUS_FROM_DB: Record<string, LegalPageStatus> = {
  DRAFT: "draft",
  PUBLISHED: "published",
  SCHEDULED: "scheduled",
};

/** Full editor state for all five legal pages (admin + API GET). */
export async function readLegalEditorState(): Promise<LegalEditorPageState[]> {
  const rows = await prisma.cmsPage.findMany({
    where: { slug: { in: [...LEGAL_CMS_SLUGS] }, deletedAt: null },
  });
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  return LEGAL_PAGES.map((def) => {
    const base = templateStateFor(def);
    const row = bySlug.get(def.cmsSlug);
    if (!row) return base;
    return {
      ...base,
      status: STATUS_FROM_DB[row.status] ?? "draft",
      titleBn: row.titleBn ?? "",
      titleEn: row.titleEn ?? "",
      bodyBn: row.bodyBn ?? "",
      bodyEn: row.bodyEn ?? "",
      updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
    };
  });
}
