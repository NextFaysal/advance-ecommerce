/**
 * Theme repository — server-side CRUD for AppTheme objects.
 *
 * All themes are stored as a single JSON blob in the Setting table under
 * key "theme.catalog", category "appearance", isPublic true.
 * This avoids schema migrations while keeping the data persistent and
 * admin-editable.
 *
 * Server-side only — do NOT import from client components.
 */
import { prisma } from "@advance-ecommerce/db";
import { randomUUID } from "crypto";
import type { AppTheme } from "./themes";
import { THEME_CATALOG_SETTING_KEY } from "./theme-engine";
import { DEFAULT_PACKAGE_ID } from "../themes/registry";
import { PACKAGE_STARTER_TOKENS } from "../themes/starter-tokens";

/* ------------------------------------------------------------------ */
/* Catalog read / write                                                */
/* ------------------------------------------------------------------ */

/* 30s in-process TTL cache around the catalog read (speed wave S3   */
/* raised it to 5 min; wave I3 lowered it back — owner reported      */
/* theme changes taking minutes to appear, and this TTL is how long */
/* OTHER Vercel isolates keep serving the pre-change catalog after   */
/* a save, since saveThemeCatalog() only clears its own process).   */
/* getThemeCatalog is on the render path, but one indexed Setting   */
/* read per 30s per isolate is trivial. A missing row caches as []  */
/* too; a DB ERROR is not cached, so a transient failure never      */
/* masks recovery for the whole TTL.                                */
const THEME_CATALOG_CACHE_TTL_MS = 30_000;
let themeCatalogCache: { at: number; catalog: AppTheme[] } | null = null;

/**
 * Lazy package transform (doc 25 §5.2, D7): catalog entries saved
 * before the package system have no packageId — they are Aurora
 * instances. The default is applied in the READ path only (idempotent,
 * no write on read); the first admin save after upgrade persists the
 * new shape via saveThemeCatalog(). Entries that already carry a
 * packageId pass through untouched — including unknown ids, which
 * resolution (src/themes/resolution.ts) falls back to Aurora for.
 */
function withDefaultPackageId(theme: AppTheme): AppTheme {
  return theme.packageId ? theme : { ...theme, packageId: DEFAULT_PACKAGE_ID };
}

/**
 * Starter-token fallback (wave E5, 2026-12-29): an instance copies
 * its package's starter tokens at creation, so a starter improvement
 * shipped later in code — Bazaar's authored dark delta (the live
 * instance stored dark:{}), new light keys like --c-brand — never
 * reached existing installs. Like withDefaultPackageId this is a
 * READ-path transform (idempotent, no write on read): the package's
 * current starter tokens are merged UNDER the instance's stored
 * tokens. Instance values always win — merchant colours are
 * preserved exactly — and only keys the instance lacks (absent or
 * blank) are filled, including the whole dark block when it is
 * empty/missing. Packages with no starter set (Aurora) and unknown
 * package ids pass through untouched.
 *
 * Consequence to know: the next admin save persists the merged view
 * (create/update/delete/set-active all round-trip getThemeCatalog),
 * which materialises the filled keys into the stored instance.
 * That is benign and idempotent — the same values the storefront
 * was already rendering — but it does mean deleting a token key
 * from an instance no longer sticks for starter-covered keys; the
 * editor sets values rather than deleting keys, so this is the
 * intended trade.
 */
/**
 * Gradient values that are the OLD platform defaults (wave E7): an
 * instance created before its package authored a gradient — or copied
 * from the catalogue defaults — stores the indigo->violet->pink
 * gradient (and indigo soft washes) verbatim, so fill-missing alone
 * never displaced it and themed storefronts rendered indigo CTAs.
 * A stored value byte-equal (modulo case/whitespace) to a platform
 * default is not a merchant choice, so it is treated as missing and
 * the package starter gradient wins. Any other stored gradient is a
 * real merchant/editor value and is preserved exactly.
 */
const STALE_PLATFORM_GRADIENTS: Record<string, ReadonlySet<string>> = {
  "--brand-gradient": new Set([
    "linear-gradient(135deg,#6366f10%,#8b5cf655%,#ec4899100%)",
  ]),
  "--brand-soft-gradient": new Set([
    "linear-gradient(135deg,#eef2ff0%,#f5f3ff100%)",
    "linear-gradient(135deg,#1e1b4b0%,#2e1065100%)",
    "linear-gradient(135deg,#1b1c3a0%,#241b45100%)",
  ]),
};

function isStalePlatformGradient(key: string, value: string): boolean {
  const stale = STALE_PLATFORM_GRADIENTS[key];
  if (!stale) return false;
  return stale.has(value.toLowerCase().replace(/\s+/g, ""));
}

function fillMissingTokens(
  starter: Record<string, string>,
  instance: Record<string, string> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = { ...starter };
  for (const [key, value] of Object.entries(instance ?? {})) {
    if (
      typeof value === "string" &&
      value.trim() !== "" &&
      !(key in starter && isStalePlatformGradient(key, value))
    ) {
      merged[key] = value;
    } else if (!(key in merged)) {
      // Blank instance value for a key the starter doesn't define:
      // keep it verbatim rather than dropping the key.
      merged[key] = value;
    }
  }
  return merged;
}

function withStarterTokenFallback(theme: AppTheme): AppTheme {
  const starter = theme.packageId
    ? PACKAGE_STARTER_TOKENS[theme.packageId]
    : undefined;
  if (!starter) return theme;
  return {
    ...theme,
    tokens: {
      light: fillMissingTokens(starter.light, theme.tokens?.light),
      dark: fillMissingTokens(starter.dark, theme.tokens?.dark),
    },
  };
}

export async function getThemeCatalog(): Promise<AppTheme[]> {
  if (
    themeCatalogCache !== null &&
    Date.now() - themeCatalogCache.at < THEME_CATALOG_CACHE_TTL_MS
  ) {
    return themeCatalogCache.catalog;
  }
  try {
    const row = await prisma.setting.findUnique({
      where: { key: THEME_CATALOG_SETTING_KEY },
    });
    if (!row) {
      themeCatalogCache = { at: Date.now(), catalog: [] };
      return [];
    }
    const catalog = (JSON.parse(row.value) as AppTheme[])
      .map(withDefaultPackageId)
      .map(withStarterTokenFallback);
    themeCatalogCache = { at: Date.now(), catalog };
    return catalog;
  } catch {
    return [];
  }
}

export async function saveThemeCatalog(themes: AppTheme[]): Promise<void> {
  await prisma.setting.upsert({
    where: { key: THEME_CATALOG_SETTING_KEY },
    update: { value: JSON.stringify(themes) },
    create: {
      key: THEME_CATALOG_SETTING_KEY,
      value: JSON.stringify(themes),
      isPublic: true,
      category: "appearance",
    },
  });
  themeCatalogCache = null;
}

/* ------------------------------------------------------------------ */
/* Individual theme operations                                         */
/* ------------------------------------------------------------------ */

export async function getThemeById(id: string): Promise<AppTheme | null> {
  const catalog = await getThemeCatalog();
  return catalog.find((t) => t.id === id) ?? null;
}

export async function getActiveTheme(): Promise<AppTheme | null> {
  const catalog = await getThemeCatalog();
  return catalog.find((t) => t.isActive) ?? null;
}

export async function createTheme(
  input: Omit<AppTheme, "id" | "createdAt" | "updatedAt">,
): Promise<AppTheme> {
  const catalog = await getThemeCatalog();
  const now = new Date().toISOString();
  const theme: AppTheme = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
  await saveThemeCatalog([...catalog, theme]);
  return theme;
}

export async function updateTheme(
  id: string,
  input: Partial<Omit<AppTheme, "id" | "createdAt">>,
): Promise<AppTheme> {
  const catalog = await getThemeCatalog();
  const idx = catalog.findIndex((t) => t.id === id);
  if (idx === -1) throw new Error(`Theme ${id} not found`);
  const updated: AppTheme = {
    ...catalog[idx]!,
    ...input,
    id,
    updatedAt: new Date().toISOString(),
  };
  catalog[idx] = updated;
  await saveThemeCatalog(catalog);
  return updated;
}

/**
 * Bump one theme's updatedAt without changing its fields (wave I3).
 * Theme OPTIONS live in a separate Setting doc, so an options save
 * otherwise leaves the catalog entry — and every client's
 * id@updatedAt CSS cache identity — untouched even though the
 * rendered shell changed. Best-effort: unknown id is a no-op.
 */
export async function touchTheme(id: string): Promise<void> {
  const catalog = await getThemeCatalog();
  if (!catalog.some((t) => t.id === id)) return;
  const now = new Date().toISOString();
  await saveThemeCatalog(
    catalog.map((t) => (t.id === id ? { ...t, updatedAt: now } : t)),
  );
}

export async function deleteTheme(id: string): Promise<void> {
  const catalog = await getThemeCatalog();
  await saveThemeCatalog(catalog.filter((t) => t.id !== id));
}

/**
 * Set one theme as active and deactivate all others.
 * Pass null to clear the active theme.
 */
export async function setActiveTheme(id: string | null): Promise<void> {
  const catalog = await getThemeCatalog();
  const next = catalog.map((t) => ({ ...t, isActive: t.id === id }));
  await saveThemeCatalog(next);
}

/* ------------------------------------------------------------------ */
/* Store default theme                                                 */
/* ------------------------------------------------------------------ */

/**
 * The store default theme — the one applied to visitors who have not
 * picked a theme themselves. Distinct from isActive (which only
 * publishes a theme to the customer picker): a catalog may have
 * several published themes but at most one store default.
 */
export async function getStoreDefaultTheme(): Promise<AppTheme | null> {
  const catalog = await getThemeCatalog();
  return catalog.find((t) => t.isStoreDefault) ?? null;
}

/**
 * Set one theme as THE store default, clearing the flag on all
 * others. Pass null to clear the store default entirely (visitors
 * then fall back to the globals.css defaults). Throws when a non-null
 * id does not exist in the catalog. Returns the previous and next
 * store default themes so callers can audit the change.
 */
export async function setStoreDefaultTheme(
  id: string | null,
): Promise<{ previous: AppTheme | null; next: AppTheme | null }> {
  const catalog = await getThemeCatalog();
  const previous = catalog.find((t) => t.isStoreDefault) ?? null;
  if (id !== null && !catalog.some((t) => t.id === id)) {
    throw new Error(`Theme ${id} not found`);
  }
  // Wave I3: bump updatedAt on the themes whose flag flips so the
  // client CSS cache identity (id@updatedAt) changes with the
  // switch — a returning visitor's bootstrap CSS is then recognised
  // as stale on the next sync instead of matching by id alone.
  const now = new Date().toISOString();
  const mapped = catalog.map((t) =>
    (t.id === id) === Boolean(t.isStoreDefault)
      ? t
      : { ...t, isStoreDefault: t.id === id, updatedAt: now },
  );
  await saveThemeCatalog(mapped);
  return { previous, next: mapped.find((t) => t.isStoreDefault) ?? null };
}
