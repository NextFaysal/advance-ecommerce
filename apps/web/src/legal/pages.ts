/**
 * Legal page registry — the five storefront legal/info routes and
 * their reserved CmsPage slugs.
 *
 * Model (legal editor slice): each route renders the merchant's
 * PUBLISHED CmsPage row (slug `legal-*`) when one exists with a
 * non-empty body; otherwise it renders the built-in DRAFT template
 * from ./content with the DRAFT badge. No row = template, so
 * existing installs need no migration or seeding — the admin editor
 * (Admin → Content → Legal Pages) creates the row on first save.
 *
 * Bodies are the same markdown subset CMS pages/blog use
 * (src/catalog/description.ts renderDescriptionHtml: `#`/`##`/`###`
 * headings, blank-line paragraphs, `-` lists, **bold**, *italic*,
 * http(s) links; raw HTML is escaped, never rendered).
 */
import {
  ABOUT_CONTENT,
  PRIVACY_CONTENT,
  REFUND_POLICY_CONTENT,
  SHIPPING_POLICY_CONTENT,
  TERMS_CONTENT,
  type LegalLocale,
  type LegalPageContent,
} from "./content";

export const LEGAL_PAGES = [
  { key: "privacy", route: "/privacy", cmsSlug: "legal-privacy", template: PRIVACY_CONTENT },
  { key: "terms", route: "/terms", cmsSlug: "legal-terms", template: TERMS_CONTENT },
  { key: "about", route: "/about", cmsSlug: "legal-about", template: ABOUT_CONTENT },
  { key: "refund", route: "/refund-policy", cmsSlug: "legal-refund", template: REFUND_POLICY_CONTENT },
  { key: "shipping", route: "/shipping-policy", cmsSlug: "legal-shipping", template: SHIPPING_POLICY_CONTENT },
] as const;

export type LegalPageKey = (typeof LEGAL_PAGES)[number]["key"];
export type LegalPageDef = (typeof LEGAL_PAGES)[number];

export const LEGAL_PAGE_KEYS = LEGAL_PAGES.map((p) => p.key) as readonly LegalPageKey[];
export const LEGAL_CMS_SLUGS = LEGAL_PAGES.map((p) => p.cmsSlug) as readonly string[];

export function legalPageByKey(key: string): LegalPageDef | undefined {
  return LEGAL_PAGES.find((p) => p.key === key);
}

export function legalPageByCmsSlug(slug: string): LegalPageDef | undefined {
  return LEGAL_PAGES.find((p) => p.cmsSlug === slug);
}

/** Reserved slugs are owned by the legal editor — the generic CMS
 *  pages API must not create/rename/delete them. */
export function isReservedLegalSlug(slug: string): boolean {
  return legalPageByCmsSlug(slug) !== undefined;
}

/**
 * Serialize a template page into the CMS body format (markdown
 * subset): each section becomes a `# heading` block followed by its
 * paragraphs, blank-line separated. This is what the editor's
 * "load template" action prefills — a starting point the merchant
 * reviews and edits, never auto-published.
 */
export function serializeLegalTemplate(content: LegalPageContent): string {
  return content.sections
    .map((section) => [`# ${section.heading}`, ...section.paragraphs].join("\n\n"))
    .join("\n\n");
}

export type LegalPageStatus = "template" | "draft" | "published" | "scheduled";

/** Serializable per-page state handed to the admin legal editor. */
export interface LegalEditorPageState {
  key: LegalPageKey;
  route: string;
  cmsSlug: string;
  status: LegalPageStatus;
  /** Saved row values; empty strings when status is "template". */
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  updatedAt: string | null;
  templateTitleBn: string;
  templateTitleEn: string;
  templateBodyBn: string;
  templateBodyEn: string;
}

export function templateStateFor(def: LegalPageDef): LegalEditorPageState {
  return {
    key: def.key,
    route: def.route,
    cmsSlug: def.cmsSlug,
    status: "template",
    titleBn: "",
    titleEn: "",
    bodyBn: "",
    bodyEn: "",
    updatedAt: null,
    templateTitleBn: def.template.bn.title,
    templateTitleEn: def.template.en.title,
    templateBodyBn: serializeLegalTemplate(def.template.bn),
    templateBodyEn: serializeLegalTemplate(def.template.en),
  };
}

export function legalTemplateTitle(def: LegalPageDef, locale: LegalLocale): string {
  return def.template[locale].title;
}
