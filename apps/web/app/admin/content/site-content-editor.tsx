"use client";
// Site content editor — header/footer menu builder + homepage hero
// slides + homepage brands pick (CMS backlog #13/#15). Strip-start
// items get a brand picker dropdown (fills label + /brand/<slug>
// href; manual fields stay editable), and the homepage brands card
// is a checkbox list whose tick order is the display order. Seeded from the DB-backed store via
// the server parent's props (src/cms/site-content.ts — Setting table,
// cms.* keys) and saved as ONE document through
// PUT /api/v1/admin/site-content. Sections the owner has never saved
// arrive as the built-in defaults and are labelled as such
// (configured: false) — saving is what makes them owner content.
// Array order IS display order; ↑/↓ buttons reorder. No drag-drop.
import { useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { CONTENT_STRINGS } from "./strings";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MediaFieldButton } from "@/media/MediaFieldButton";
import {
  newSiteContentId,
  type FooterMenuGroup,
  type HeroSlide,
  type SiteContent,
  type SiteContentConfigured,
  type SiteMenuChild,
  type SiteMenuItem,
  type StripStartItem,
} from "@/cms/site-content-types";
import { apiErrorText } from "@/admin/api-error";

const inputCls = "h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-ring";
const areaCls = "w-full rounded-xl border border-border bg-card px-3 py-2 text-sm shadow-xs outline-none transition focus:border-ring";

function TextField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-text-muted">{label}</span>
      <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className={inputCls} />
    </label>
  );
}

function RowControls({ onUp, onDown, onDelete }: { onUp: () => void; onDown: () => void; onDelete: () => void }) {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  return (
    <span className="flex shrink-0 gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={onUp} aria-label={s.moveUp}>↑</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onDown} aria-label={s.moveDown}>↓</Button>
      <Button type="button" size="sm" variant="destructive" onClick={onDelete}>{s.deleteBtn}</Button>
    </span>
  );
}

function VisibleToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function move<T>(arr: T[], index: number, delta: number): T[] {
  const next = [...arr];
  const target = index + delta;
  if (target < 0 || target >= next.length) return arr;
  const [item] = next.splice(index, 1);
  if (!item) return arr;
  next.splice(target, 0, item);
  return next;
}

/** Slim brand option passed from the server page (listBrandsAdmin). */
export interface SiteContentBrandOption {
  name: string;
  slug: string;
  logoUrl: string | null;
}

/** One pickable link target (category / CMS page / product) passed
 *  from the server page. `note` flags targets that exist in admin
 *  but will not render publicly yet, so the owner is not surprised
 *  by a dead menu link. */
export interface SiteContentLinkOption {
  href: string;
  labelBn: string;
  labelEn: string;
  note?: "off" | "empty" | "unpublished";
}

export interface SiteContentLinkGroups {
  categories: SiteContentLinkOption[];
  pages: SiteContentLinkOption[];
  products: SiteContentLinkOption[];
}

/** Built-in storefront pages every install has — labels mirror the
 *  DEFAULT_HEADER/FOOTER_MENU wording in site-content-types. */
const BUILTIN_LINK_OPTIONS: SiteContentLinkOption[] = [
  { href: "/", labelBn: "হোমপেজ", labelEn: "Home" },
  { href: "/shop", labelBn: "দোকান (সব পণ্য)", labelEn: "Shop (all products)" },
  { href: "/brands", labelBn: "সব ব্র্যান্ড", labelEn: "All Brands" },
  { href: "/blog", labelBn: "ব্লগ", labelEn: "Blog" },
  { href: "/search", labelBn: "পণ্য খুঁজুন", labelEn: "Search Products" },
  { href: "/wishlist", labelBn: "উইশলিস্ট", labelEn: "Wishlist" },
  { href: "/compare", labelBn: "তুলনা করুন", labelEn: "Compare" },
  { href: "/recently-viewed", labelBn: "সম্প্রতি দেখা", labelEn: "Recently Viewed" },
  { href: "/track", labelBn: "অর্ডার ট্র্যাক", labelEn: "Track Order" },
  { href: "/faq", labelBn: "জিজ্ঞাসা (FAQ)", labelEn: "FAQ" },
  { href: "/kb", labelBn: "সাহায্য কেন্দ্র", labelEn: "Knowledge Base" },
  { href: "/contact", labelBn: "যোগাযোগ", labelEn: "Contact" },
  { href: "/about", labelBn: "আমাদের কথা", labelEn: "Our Story" },
  { href: "/shipping-policy", labelBn: "ডেলিভারি নীতিমালা", labelEn: "Shipping Policy" },
  { href: "/refund-policy", labelBn: "রিটার্ন ও রিফান্ড", labelEn: "Returns & Refunds" },
  { href: "/privacy", labelBn: "গোপনীয়তা নীতি", labelEn: "Privacy Policy" },
  { href: "/terms", labelBn: "শর্তাবলি", labelEn: "Terms" },
];

/**
 * Link picker (wave L1-B): hand-typed menu/CTA URLs were the top
 * small-gap — a typo'd slug silently 404s. Picking fills href (and,
 * for menu rows, both labels); the manual fields stay editable and
 * win afterwards, exactly like the earlier strip brand picker.
 * The select reflects the current href only while it still matches
 * a known target; manual/external URLs fall back to the placeholder.
 */
function LinkPicker({
  href,
  brands,
  linkGroups,
  onPick,
}: {
  href: string;
  brands: SiteContentBrandOption[];
  linkGroups: SiteContentLinkGroups;
  onPick: (opt: SiteContentLinkOption) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  const brandOptions: SiteContentLinkOption[] = brands.map((b) => ({
    href: `/brand/${b.slug}`,
    labelBn: b.name,
    labelEn: b.name,
  }));
  const groups: { label: string; options: SiteContentLinkOption[] }[] = [
    { label: s.linkGroupBuiltin, options: BUILTIN_LINK_OPTIONS },
    { label: s.linkGroupCategories, options: linkGroups.categories },
    { label: s.linkGroupBrands, options: brandOptions },
    { label: s.linkGroupPages, options: linkGroups.pages },
    { label: s.linkGroupProducts, options: linkGroups.products },
  ].filter((g) => g.options.length > 0);
  const all = groups.flatMap((g) => g.options);
  const noteText = (note: SiteContentLinkOption["note"]) =>
    note === "off" ? ` ${s.linkCategoryOff}` : note === "empty" ? ` ${s.linkCategoryEmpty}` : note === "unpublished" ? ` ${s.linkPageNotPublished}` : "";
  return (
    <label className="block max-w-md">
      <span className="mb-1 block text-xs font-medium text-text-muted">{s.linkPicker}</span>
      <select
        value={all.some((o) => o.href === href) ? href : ""}
        onChange={(e) => {
          const opt = all.find((o) => o.href === e.target.value);
          if (opt) onPick(opt);
        }}
        className={inputCls}
      >
        <option value="">{s.linkPicker}</option>
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => (
              <option key={o.href} value={o.href}>
                {(locale === "en" ? o.labelEn || o.labelBn : o.labelBn || o.labelEn)} ({o.href}){noteText(o.note)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/** Inline hint shown on a row whose Visible/Active toggle is off —
 *  otherwise a hidden item looks identical to a live one. */
function HiddenHint() {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  return <p className="mt-2 text-xs font-medium text-warning-solid">⚠ {s.hiddenHint}</p>;
}

function DefaultsNote({ configured, what }: { configured: boolean; what: string }) {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  if (configured) return null;
  return (
    <p className="mb-3 rounded-xl bg-warning-soft p-3 text-sm text-warning-solid">
      {interpolate(s.defaultsNote, { what })}
    </p>
  );
}

export default function SiteContentEditor({
  initial,
  configured: initialConfigured,
  brands = [],
  linkGroups = { categories: [], pages: [], products: [] },
}: {
  initial: SiteContent;
  configured: SiteContentConfigured;
  /** Brand options for the strip picker + homepage brands card. */
  brands?: SiteContentBrandOption[];
  /** Category / CMS page / product targets for the link pickers. */
  linkGroups?: SiteContentLinkGroups;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  const [stripStartItems, setStripStartItems] = useState<StripStartItem[]>(() => structuredClone(initial.stripStartItems ?? []));
  const [headerMenu, setHeaderMenu] = useState<SiteMenuItem[]>(() => structuredClone(initial.headerMenu));
  const [footerMenu, setFooterMenu] = useState<FooterMenuGroup[]>(() => structuredClone(initial.footerMenu));
  const [heroSlides, setHeroSlides] = useState<HeroSlide[]>(() => structuredClone(initial.heroSlides));
  // Homepage brand pick (slugs, selection order = display order).
  // ?? [] keeps pre-picker payloads (no such field) working.
  const [homeBrandSlugs, setHomeBrandSlugs] = useState<string[]>(() => [...(initial.homeBrandSlugs ?? [])]);
  const [configured, setConfigured] = useState<SiteContentConfigured>(initialConfigured);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/v1/admin/site-content", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stripStartItems, headerMenu, footerMenu, heroSlides, homeBrandSlugs }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: { message?: string; details?: unknown } } | null;
        const details = Array.isArray(json?.error?.details) ? interpolate(s.problemsSuffix, { count: json.error.details.length }) : "";
        setNotice(`${interpolate(s.saveFailed, { msg: apiErrorText(json?.error, locale, `HTTP ${res.status}`)})}${details}`);
        return;
      }
      const json = (await res.json()) as { data: SiteContent & { configured: SiteContentConfigured } };
      setStripStartItems(json.data.stripStartItems ?? []);
      setHeaderMenu(json.data.headerMenu);
      setFooterMenu(json.data.footerMenu);
      setHeroSlides(json.data.heroSlides);
      setHomeBrandSlugs(json.data.homeBrandSlugs ?? []);
      setConfigured(json.data.configured);
      setNotice(s.savedMsg);
    } catch {
      setNotice(s.saveFailedNetwork);
    } finally {
      setSaving(false);
    }
  }

  const patchStrip = (i: number, patch: Partial<StripStartItem>) =>
    setStripStartItems((prev) => prev.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const patchHeader = (i: number, patch: Partial<SiteMenuItem>) =>
    setHeaderMenu((prev) => prev.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const patchHeaderChild = (i: number, k: number, patch: Partial<SiteMenuChild>) =>
    setHeaderMenu((prev) =>
      prev.map((it, j) => (j === i ? { ...it, children: it.children.map((c, m) => (m === k ? { ...c, ...patch } : c)) } : it)),
    );
  const patchFooterGroup = (i: number, patch: Partial<FooterMenuGroup>) =>
    setFooterMenu((prev) => prev.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const patchFooterLink = (i: number, k: number, patch: Partial<SiteMenuChild>) =>
    setFooterMenu((prev) =>
      prev.map((g, j) => (j === i ? { ...g, links: g.links.map((l, m) => (m === k ? { ...l, ...patch } : l)) } : g)),
    );
  const patchSlide = (i: number, patch: Partial<HeroSlide>) =>
    setHeroSlides((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  // Tick = append (selection order is display order); untick = remove.
  const toggleHomeBrand = (slug: string, checked: boolean) =>
    setHomeBrandSlugs((prev) =>
      checked ? (prev.includes(slug) ? prev : [...prev, slug]) : prev.filter((x) => x !== slug),
    );
  // Slugs picked earlier whose brand row has since been deleted —
  // shown (ticked) so the owner can untick them instead of silently
  // carrying a dead slug in every save.
  const orphanHomeBrandSlugs = homeBrandSlugs.filter((slug) => !brands.some((b) => b.slug === slug));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={save} disabled={saving}>
          {saving ? s.saving : s.saveAll}
        </Button>
        <span className="text-xs text-text-muted">{s.saveNote}</span>
      </div>
      {notice ? <p role="status" className="rounded-xl bg-surface-2 px-4 py-3 text-sm">{notice}</p> : null}

      {/* ---------------- Strip start items (wave J1) ---------------- */}
      <Card>
        <h3 className="mb-1 font-display text-base font-semibold text-text-main">{s.stripStart}</h3>
        <p className="mb-3 text-sm text-text-muted">{s.stripStartDesc}</p>
        <DefaultsNote configured={configured.stripStartItems} what={s.stripStartWhat} />
        <div className="space-y-3">
          {stripStartItems.map((item, i) => (
            <div key={item.id} className={`space-y-3 rounded-2xl border border-border/60 bg-surface-2/40 p-4 ${item.visible ? "" : "opacity-70"}`}>
              <LinkPicker
                href={item.href}
                brands={brands}
                linkGroups={linkGroups}
                onPick={(opt) => patchStrip(i, { href: opt.href, labelBn: opt.labelBn, labelEn: opt.labelEn })}
              />
              {brands.length === 0 ? <p className="text-xs text-text-muted">{s.brandPickerEmpty}</p> : null}
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
                <TextField label={s.labelBn} value={item.labelBn} onChange={(v) => patchStrip(i, { labelBn: v })} />
                <TextField label={s.labelEn} value={item.labelEn} onChange={(v) => patchStrip(i, { labelEn: v })} />
                <TextField label={s.linkUrl} value={item.href} placeholder={s.stripLinkHint} onChange={(v) => patchStrip(i, { href: v })} />
                <VisibleToggle label={s.visible} checked={item.visible} onChange={(v) => patchStrip(i, { visible: v })} />
                <RowControls
                  onUp={() => setStripStartItems((p) => move(p, i, -1))}
                  onDown={() => setStripStartItems((p) => move(p, i, 1))}
                  onDelete={() => setStripStartItems((p) => p.filter((_, j) => j !== i))}
                />
              </div>
              {!item.visible ? <HiddenHint /> : null}
            </div>
          ))}
          {stripStartItems.length === 0 ? (
            <p className="text-sm text-text-muted">{s.stripStartEmpty}</p>
          ) : null}
        </div>
        <Button
          type="button" variant="secondary" className="mt-3"
          onClick={() => setStripStartItems((p) => [...p, { id: newSiteContentId("strip"), labelBn: "", labelEn: "", href: "/brand/", visible: true }])}
        >
          {s.addStripStartItem}
        </Button>
      </Card>

      {/* ---------------- Header menu ---------------- */}
      <Card>
        <h3 className="mb-1 font-display text-base font-semibold text-text-main">{s.headerMenu}</h3>
        <p className="mb-3 text-sm text-text-muted">
          {s.headerMenuDesc}
        </p>
        <DefaultsNote configured={configured.headerMenu} what={s.headerMenuWhat} />
        <div className="space-y-3">
          {headerMenu.map((item, i) => (
            <div key={item.id} className={`rounded-2xl border border-border/60 bg-surface-2/40 p-4 ${item.visible ? "" : "opacity-70"}`}>
              <div className="mb-3">
                <LinkPicker
                  href={item.href}
                  brands={brands}
                  linkGroups={linkGroups}
                  onPick={(opt) => patchHeader(i, { href: opt.href, labelBn: opt.labelBn, labelEn: opt.labelEn })}
                />
              </div>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
                <TextField label={s.labelBn} value={item.labelBn} onChange={(v) => patchHeader(i, { labelBn: v })} />
                <TextField label={s.labelEn} value={item.labelEn} onChange={(v) => patchHeader(i, { labelEn: v })} />
                <TextField label={s.linkUrl} value={item.href} onChange={(v) => patchHeader(i, { href: v })} />
                <VisibleToggle label={s.visible} checked={item.visible} onChange={(v) => patchHeader(i, { visible: v })} />
                <RowControls
                  onUp={() => setHeaderMenu((p) => move(p, i, -1))}
                  onDown={() => setHeaderMenu((p) => move(p, i, 1))}
                  onDelete={() => setHeaderMenu((p) => p.filter((_, j) => j !== i))}
                />
              </div>
              {!item.visible ? <HiddenHint /> : null}
              <div className="mt-3 space-y-3 border-l-2 border-border pl-4">
                {item.children.map((child, k) => (
                  <div key={child.id} className={`space-y-2 ${child.visible ? "" : "opacity-70"}`}>
                    <LinkPicker
                      href={child.href}
                      brands={brands}
                      linkGroups={linkGroups}
                      onPick={(opt) => patchHeaderChild(i, k, { href: opt.href, labelBn: opt.labelBn, labelEn: opt.labelEn })}
                    />
                  <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
                    <TextField label={s.subLabelBn} value={child.labelBn} onChange={(v) => patchHeaderChild(i, k, { labelBn: v })} />
                    <TextField label={s.subLabelEn} value={child.labelEn} onChange={(v) => patchHeaderChild(i, k, { labelEn: v })} />
                    <TextField label={s.linkUrl} value={child.href} onChange={(v) => patchHeaderChild(i, k, { href: v })} />
                    <VisibleToggle label={s.visible} checked={child.visible} onChange={(v) => patchHeaderChild(i, k, { visible: v })} />
                    <RowControls
                      onUp={() => patchHeader(i, { children: move(item.children, k, -1) })}
                      onDown={() => patchHeader(i, { children: move(item.children, k, 1) })}
                      onDelete={() => patchHeader(i, { children: item.children.filter((_, m) => m !== k) })}
                    />
                  </div>
                  {!child.visible ? <HiddenHint /> : null}
                  </div>
                ))}
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => patchHeader(i, { children: [...item.children, { id: newSiteContentId("hmc"), labelBn: "", labelEn: "", href: "/", visible: true }] })}
                >
                  {s.addSubItem}
                </Button>
              </div>
            </div>
          ))}
          {headerMenu.length === 0 ? <p className="text-sm text-text-muted">{s.headerMenuEmpty}</p> : null}
        </div>
        <p className="mt-2 text-xs text-text-muted">{s.linkPickerHint}</p>
        <Button
          type="button" variant="secondary" className="mt-3"
          onClick={() => setHeaderMenu((p) => [...p, { id: newSiteContentId("hm"), labelBn: "", labelEn: "", href: "/", visible: true, children: [] }])}
        >
          {s.addMenuItem}
        </Button>
      </Card>

      {/* ---------------- Footer menu ---------------- */}
      <Card>
        <h3 className="mb-1 font-display text-base font-semibold text-text-main">{s.footerMenu}</h3>
        <p className="mb-3 text-sm text-text-muted">
          {s.footerMenuDesc}
        </p>
        <DefaultsNote configured={configured.footerMenu} what={s.footerMenuWhat} />
        <div className="space-y-3">
          {footerMenu.map((group, i) => (
            <div key={group.id} className={`rounded-2xl border border-border/60 bg-surface-2/40 p-4 ${group.visible ? "" : "opacity-70"}`}>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto_auto]">
                <TextField label={s.groupHeadingBn} value={group.headingBn} onChange={(v) => patchFooterGroup(i, { headingBn: v })} />
                <TextField label={s.groupHeadingEn} value={group.headingEn} onChange={(v) => patchFooterGroup(i, { headingEn: v })} />
                <VisibleToggle label={s.visible} checked={group.visible} onChange={(v) => patchFooterGroup(i, { visible: v })} />
                <RowControls
                  onUp={() => setFooterMenu((p) => move(p, i, -1))}
                  onDown={() => setFooterMenu((p) => move(p, i, 1))}
                  onDelete={() => setFooterMenu((p) => p.filter((_, j) => j !== i))}
                />
              </div>
              {!group.visible ? <HiddenHint /> : null}
              <div className="mt-3 space-y-3 border-l-2 border-border pl-4">
                {group.links.map((link, k) => (
                  <div key={link.id} className={`space-y-2 ${link.visible ? "" : "opacity-70"}`}>
                    <LinkPicker
                      href={link.href}
                      brands={brands}
                      linkGroups={linkGroups}
                      onPick={(opt) => patchFooterLink(i, k, { href: opt.href, labelBn: opt.labelBn, labelEn: opt.labelEn })}
                    />
                  <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
                    <TextField label={s.labelBn} value={link.labelBn} onChange={(v) => patchFooterLink(i, k, { labelBn: v })} />
                    <TextField label={s.labelEn} value={link.labelEn} onChange={(v) => patchFooterLink(i, k, { labelEn: v })} />
                    <TextField label={s.linkUrl} value={link.href} onChange={(v) => patchFooterLink(i, k, { href: v })} />
                    <VisibleToggle label={s.visible} checked={link.visible} onChange={(v) => patchFooterLink(i, k, { visible: v })} />
                    <RowControls
                      onUp={() => patchFooterGroup(i, { links: move(group.links, k, -1) })}
                      onDown={() => patchFooterGroup(i, { links: move(group.links, k, 1) })}
                      onDelete={() => patchFooterGroup(i, { links: group.links.filter((_, m) => m !== k) })}
                    />
                  </div>
                  {!link.visible ? <HiddenHint /> : null}
                  </div>
                ))}
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => patchFooterGroup(i, { links: [...group.links, { id: newSiteContentId("fml"), labelBn: "", labelEn: "", href: "/", visible: true }] })}
                >
                  {s.addLink}
                </Button>
              </div>
            </div>
          ))}
          {footerMenu.length === 0 ? <p className="text-sm text-text-muted">{s.footerMenuEmpty}</p> : null}
        </div>
        <Button
          type="button" variant="secondary" className="mt-3"
          onClick={() => setFooterMenu((p) => [...p, { id: newSiteContentId("fm"), headingBn: "", headingEn: "", visible: true, links: [] }])}
        >
          {s.addGroup}
        </Button>
      </Card>

      {/* ---------------- Hero slides ---------------- */}
      <Card>
        <h3 className="mb-1 font-display text-base font-semibold text-text-main">{s.heroTitle}</h3>
        <p className="mb-3 text-sm text-text-muted">
          {s.heroDesc}
        </p>
        <DefaultsNote configured={configured.heroSlides} what={s.heroWhat} />
        <div className="space-y-3">
          {heroSlides.length > 0 && !heroSlides.some((slide) => slide.active) ? (
            <p className="rounded-xl bg-warning-soft p-3 text-sm text-warning-solid">⚠ {s.heroAllInactiveHint}</p>
          ) : null}
          {heroSlides.map((slide, i) => (
            <div key={slide.id} className={`rounded-2xl border border-border/60 bg-surface-2/40 p-4 ${slide.active ? "" : "opacity-70"}`}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold">{interpolate(s.slideN, { n: i + 1 })}</span>
                <span className="flex items-center gap-3">
                  <VisibleToggle label={s.active} checked={slide.active} onChange={(v) => patchSlide(i, { active: v })} />
                  <RowControls
                    onUp={() => setHeroSlides((p) => move(p, i, -1))}
                    onDown={() => setHeroSlides((p) => move(p, i, 1))}
                    onDelete={() => setHeroSlides((p) => p.filter((_, j) => j !== i))}
                  />
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField label={s.headlineBn} value={slide.headlineBn} onChange={(v) => patchSlide(i, { headlineBn: v })} />
                <TextField label={s.headlineEn} value={slide.headlineEn} onChange={(v) => patchSlide(i, { headlineEn: v })} />
                <TextField label={s.subtextBn} value={slide.subtextBn} onChange={(v) => patchSlide(i, { subtextBn: v })} />
                <TextField label={s.subtextEn} value={slide.subtextEn} onChange={(v) => patchSlide(i, { subtextEn: v })} />
                <TextField label={s.ctaBn} value={slide.ctaLabelBn} onChange={(v) => patchSlide(i, { ctaLabelBn: v })} />
                <TextField label={s.ctaEn} value={slide.ctaLabelEn} onChange={(v) => patchSlide(i, { ctaLabelEn: v })} />
                <div className="space-y-2">
                  <LinkPicker
                    href={slide.ctaHref}
                    brands={brands}
                    linkGroups={linkGroups}
                    onPick={(opt) => patchSlide(i, { ctaHref: opt.href })}
                  />
                  <TextField label={s.ctaLink} value={slide.ctaHref} onChange={(v) => patchSlide(i, { ctaHref: v })} placeholder="/shop" />
                </div>
                <div>
                  <TextField
                    label={s.imageUrl} value={slide.imageUrl ?? ""}
                    onChange={(v) => patchSlide(i, { imageUrl: v.trim() === "" ? null : v })}
                    placeholder="https://…"
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <MediaFieldButton onSelect={(url) => patchSlide(i, { imageUrl: url })} />
                    {slide.imageUrl ? (
                      <span className="flex items-center gap-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={slide.imageUrl} alt={s.heroImagePreview} className="h-11 w-20 rounded-lg border border-border bg-card object-cover" />
                        <span className="text-xs text-text-muted">{s.heroImagePreview}</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
              {!slide.active ? <p className="mt-2 text-xs font-medium text-warning-solid">⚠ {s.heroInactiveHint}</p> : null}
            </div>
          ))}
          {heroSlides.length === 0 ? (
            <p className="text-sm text-text-muted">{s.noSlides}</p>
          ) : null}
        </div>
        <Button
          type="button" variant="secondary" className="mt-3"
          onClick={() =>
            setHeroSlides((p) => [
              ...p,
              {
                id: newSiteContentId("hs"), headlineBn: "", headlineEn: "", subtextBn: "", subtextEn: "",
                ctaLabelBn: "এখনই কিনুন", ctaLabelEn: "Shop Now", ctaHref: "/shop", imageUrl: null, active: true,
              },
            ])
          }
        >
          {s.addSlide}
        </Button>
      </Card>

      {/* ---------------- Homepage brands pick ---------------- */}
      <Card>
        <h3 className="mb-1 font-display text-base font-semibold text-text-main">{s.homeBrandsTitle}</h3>
        <p className="mb-3 text-sm text-text-muted">{s.homeBrandsDesc}</p>
        <DefaultsNote configured={configured.homeBrandSlugs} what={s.homeBrandsWhat} />
        {brands.length === 0 && orphanHomeBrandSlugs.length === 0 ? (
          <p className="text-sm text-text-muted">{s.brandPickerEmpty}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {brands.map((brand) => {
              const order = homeBrandSlugs.indexOf(brand.slug);
              return (
                <label
                  key={brand.slug}
                  className="flex cursor-pointer items-center gap-3 rounded-2xl border border-border/60 bg-surface-2/40 p-3"
                >
                  <input
                    type="checkbox"
                    checked={order >= 0}
                    onChange={(e) => toggleHomeBrand(brand.slug, e.target.checked)}
                  />
                  {brand.logoUrl ? (
                    <img src={brand.logoUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg border border-border bg-card object-contain" />
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-main">{brand.name}</span>
                    <span className="block truncate text-xs text-text-muted">/brand/{brand.slug}</span>
                  </span>
                  {order >= 0 ? (
                    <span className="tnum shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand-ink">
                      {order + 1}
                    </span>
                  ) : null}
                </label>
              );
            })}
            {orphanHomeBrandSlugs.map((slug) => (
              <label
                key={slug}
                className="flex cursor-pointer items-center gap-3 rounded-2xl border border-border/60 bg-surface-2/40 p-3"
              >
                <input
                  type="checkbox"
                  checked
                  onChange={(e) => toggleHomeBrand(slug, e.target.checked)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text-main">/brand/{slug}</span>
                  <span className="block text-xs text-text-muted">{s.homeBrandMissing}</span>
                </span>
                <span className="tnum shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand-ink">
                  {homeBrandSlugs.indexOf(slug) + 1}
                </span>
              </label>
            ))}
          </div>
        )}
        <p className="mt-3 text-sm text-text-muted">
          {homeBrandSlugs.length === 0
            ? s.homeBrandsAllNote
            : interpolate(s.homeBrandsSelected, { count: homeBrandSlugs.length })}
        </p>
      </Card>
    </div>
  );
}
