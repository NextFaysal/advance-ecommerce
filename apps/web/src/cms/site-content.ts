// Site content store — DB-backed (Prisma `Setting` table).
//
// SCHEMA GAP (precise): the Prisma schema has NO Menu / SiteContent
// model (checked packages/db/prisma/schema.prisma — CmsPage, CmsPost,
// SeoRedirect and LandingPage exist; nothing for navigation menus or
// homepage slides, and this change may not migrate). The closest
// existing persistence the codebase already uses for storefront-facing
// configuration is the `Setting` key-value table, so each site-content
// section is stored there as one JSON document:
//
//   key "cms.menu.strip_start" -> StripStartItem[] (wave J1)
//   key "cms.menu.header"      -> SiteMenuItem[]   (isPublic, plain)
//   key "cms.menu.footer"      -> FooterMenuGroup[]
//   key "cms.home.hero_slides" -> HeroSlide[]
//   key "cms.home.brands"      -> string[] (brand slugs, display order)
//
// A missing row (or an unreadable value) means "not configured": the
// reader falls back to the BUILT-IN DEFAULTS in site-content-types.ts
// and reports configured: false for that section — defaults are code,
// never passed off as saved CMS content. Writes are validated with
// the same zod schemas the admin API uses, so a stored value always
// parses back; a hand-corrupted row degrades to defaults, it never
// breaks the storefront.
import { prisma } from "@advance-ecommerce/db";
import {
  DEFAULT_FOOTER_MENU,
  DEFAULT_HEADER_MENU,
  DEFAULT_HERO_SLIDES,
  DEFAULT_HOME_BRAND_SLUGS,
  DEFAULT_STRIP_START_ITEMS,
  activeHeroSlides,
  visibleFooterMenu,
  visibleHeaderMenu,
  visibleStripStartItems,
  type FooterMenuGroup,
  type HeroSlide,
  type SiteContent,
  type SiteContentConfigured,
  type SiteMenuItem,
  type StripStartItem,
} from "./site-content-types";
import {
  footerMenuGroupSchema,
  heroSlideSchema,
  homeBrandSlugsSchema,
  siteMenuItemSchema,
  stripStartItemSchema,
} from "./site-content-schema";
import { z } from "zod";

export const SITE_CONTENT_KEYS = {
  stripStartItems: "cms.menu.strip_start",
  headerMenu: "cms.menu.header",
  footerMenu: "cms.menu.footer",
  heroSlides: "cms.home.hero_slides",
  homeBrandSlugs: "cms.home.brands",
} as const;

export interface SiteContentRead {
  content: SiteContent;
  configured: SiteContentConfigured;
}

function parseSection<T>(raw: string | null, schema: z.ZodType<T[], z.ZodTypeDef, unknown>, fallback: T[]): { items: T[]; configured: boolean } {
  if (raw === null || raw.trim() === "") return { items: fallback, configured: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = schema.safeParse(parsed);
    if (!result.success) return { items: fallback, configured: false };
    return { items: result.data, configured: true };
  } catch {
    return { items: fallback, configured: false };
  }
}

/** Full document as the admin editor needs it: invisible items and
 *  inactive slides included, defaults substituted per-section. */
export async function readSiteContent(): Promise<SiteContentRead> {
  let rows: Array<{ key: string; value: string; valueEncrypted: boolean }> = [];
  try {
    rows = await prisma.setting.findMany({
      where: { key: { in: Object.values(SITE_CONTENT_KEYS) } },
    });
  } catch {
    return {
      content: { stripStartItems: DEFAULT_STRIP_START_ITEMS, headerMenu: DEFAULT_HEADER_MENU, footerMenu: DEFAULT_FOOTER_MENU, heroSlides: DEFAULT_HERO_SLIDES, homeBrandSlugs: DEFAULT_HOME_BRAND_SLUGS },
      configured: { stripStartItems: false, headerMenu: false, footerMenu: false, heroSlides: false, homeBrandSlugs: false },
    };
  }
  const byKey = new Map(rows.map((r) => [r.key, r.valueEncrypted ? null : r.value]));
  const strip = parseSection<StripStartItem>(
    byKey.get(SITE_CONTENT_KEYS.stripStartItems) ?? null, z.array(stripStartItemSchema), DEFAULT_STRIP_START_ITEMS,
  );
  const header = parseSection<SiteMenuItem>(
    byKey.get(SITE_CONTENT_KEYS.headerMenu) ?? null, z.array(siteMenuItemSchema), DEFAULT_HEADER_MENU,
  );
  const footer = parseSection<FooterMenuGroup>(
    byKey.get(SITE_CONTENT_KEYS.footerMenu) ?? null, z.array(footerMenuGroupSchema), DEFAULT_FOOTER_MENU,
  );
  const slides = parseSection<HeroSlide>(
    byKey.get(SITE_CONTENT_KEYS.heroSlides) ?? null, z.array(heroSlideSchema), DEFAULT_HERO_SLIDES,
  );
  const homeBrands = parseSection<string>(
    byKey.get(SITE_CONTENT_KEYS.homeBrandSlugs) ?? null, homeBrandSlugsSchema, DEFAULT_HOME_BRAND_SLUGS,
  );
  return {
    content: { stripStartItems: strip.items, headerMenu: header.items, footerMenu: footer.items, heroSlides: slides.items, homeBrandSlugs: homeBrands.items },
    configured: {
      stripStartItems: strip.configured,
      headerMenu: header.configured,
      footerMenu: footer.configured,
      heroSlides: slides.configured,
      homeBrandSlugs: homeBrands.configured,
    },
  };
}

/** Replace all sections atomically-ish (one upsert per key; each key
 *  is independent, and the admin editor always saves the whole
 *  document). Input MUST already be validated by siteContentInputSchema
 *  (the admin route does); values are stored unencrypted + isPublic
 *  because menus/slides are rendered on the public storefront. */
export async function saveSiteContent(content: SiteContent, actorId: string): Promise<void> {
  const docs: Array<{ key: string; value: string; description: string }> = [
    { key: SITE_CONTENT_KEYS.stripStartItems, value: JSON.stringify(content.stripStartItems), description: "Storefront category-strip start items (CMS site content, JSON)" },
    { key: SITE_CONTENT_KEYS.headerMenu, value: JSON.stringify(content.headerMenu), description: "Storefront header menu (CMS site content, JSON)" },
    { key: SITE_CONTENT_KEYS.footerMenu, value: JSON.stringify(content.footerMenu), description: "Storefront footer menu groups (CMS site content, JSON)" },
    { key: SITE_CONTENT_KEYS.heroSlides, value: JSON.stringify(content.heroSlides), description: "Homepage hero campaign slides (CMS site content, JSON)" },
    { key: SITE_CONTENT_KEYS.homeBrandSlugs, value: JSON.stringify(content.homeBrandSlugs ?? []), description: "Homepage brands rail pick — brand slugs in display order, empty = all brands with products (CMS site content, JSON)" },
  ];
  for (const doc of docs) {
    await prisma.setting.upsert({
      where: { key: doc.key },
      create: {
        key: doc.key,
        value: doc.value,
        valueEncrypted: false,
        isPublic: true,
        description: doc.description,
        category: "general",
        updatedById: actorId,
      },
      update: { value: doc.value, valueEncrypted: false, isPublic: true, updatedById: actorId },
    });
  }
}

/** Storefront read: visible-filtered menus + active slides only.
 *  Fail-safe — any DB problem degrades to the built-in defaults so
 *  the shell/homepage never break (same convention as the catalog
 *  server reads). `configured` still reports what the DB said. */
export async function getStorefrontSiteContent(): Promise<SiteContentRead> {
  try {
    const { content, configured } = await readSiteContent();
    return {
      content: {
        stripStartItems: visibleStripStartItems(content.stripStartItems),
        headerMenu: visibleHeaderMenu(content.headerMenu),
        footerMenu: visibleFooterMenu(content.footerMenu),
        heroSlides: activeHeroSlides(content.heroSlides),
        // No visibility filter: the slug list IS the owner's pick
        // (empty = all brands with products, decided by the homepage).
        homeBrandSlugs: content.homeBrandSlugs ?? [],
      },
      configured,
    };
  } catch {
    return {
      content: {
        stripStartItems: [],
        headerMenu: visibleHeaderMenu(DEFAULT_HEADER_MENU),
        footerMenu: visibleFooterMenu(DEFAULT_FOOTER_MENU),
        heroSlides: [],
        homeBrandSlugs: [],
      },
      configured: { stripStartItems: false, headerMenu: false, footerMenu: false, heroSlides: false, homeBrandSlugs: false },
    };
  }
}

/** Homepage helper: just the active slides (empty = static hero). */
export async function getActiveHeroSlides(): Promise<HeroSlide[]> {
  const { content } = await getStorefrontSiteContent();
  return content.heroSlides;
}
