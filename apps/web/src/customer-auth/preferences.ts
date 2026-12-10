/**
 * Customer account preferences — server persistence (Wave 4C, doc 36,
 * item A2).
 *
 * Until this wave, a signed-in customer's language / store-theme /
 * numeral choices lived only in this browser (cookie + localStorage
 * via the LocaleProvider / ThemeProvider / numerals plumbing), so
 * they did not follow the customer to another device.
 *
 * Persistence choice (NO schema change this wave): the Customer model
 * has no preferences/Json column. Preferences persist as ONE JSON
 * document per customer in the Setting table under the key
 * `customers.prefs.<customerId>`, written directly via
 * prisma.setting.upsert + invalidateSettingCache — the established
 * doc-store pattern used by customers.notes.<customerId>,
 * orders.workflow_stages and warehouse.pick_lists (the generic
 * setSetting() rejects unregistered keys, so doc stores write
 * directly). Honest label: a Setting document, not a Customer column.
 *
 * Sync contract (client side: src/customer-auth/preference-sync.tsx):
 *  - On login / page load the server doc is fetched; when it carries
 *    values, the SERVER wins and they are applied locally.
 *  - Local changes afterwards write through (PUT replaces the doc,
 *    stamping updatedAt). There are no per-field timestamps, so
 *    conflict resolution is whole-doc: last write wins, and a fresh
 *    login re-applies the server copy.
 *  - Guests never call the API — their choices stay in
 *    localStorage/cookies exactly as before.
 *
 * Reads fail SAFE: a missing/corrupt doc = no saved preferences.
 * Writes throw on DB failure — the route reports 503 rather than
 * claiming a save that did not happen.
 */
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { invalidateSettingCache } from "@/lib/settings";
import { isLocale, type Locale } from "@/i18n/locale";
import type { NumeralScript } from "@/lib/numerals";

export interface CustomerPreferences {
  /** The customer's own language, or null when never saved. */
  locale: Locale | null;
  /** Selected store theme id, or null for "no personal pick" —
   *  undefined in the doc means the field was never saved. */
  themeId: string | null;
  /** Bengali-numerals display preference, or null when never saved. */
  numerals: NumeralScript | null;
  /** ISO timestamp of the last write; null when nothing is saved. */
  updatedAt: string | null;
}

export const EMPTY_CUSTOMER_PREFERENCES: CustomerPreferences = {
  locale: null,
  themeId: null,
  numerals: null,
  updatedAt: null,
};

const preferencesDocSchema = z.object({
  locale: z.enum(["bn", "en"]).nullable().optional(),
  themeId: z.string().max(128).nullable().optional(),
  numerals: z.enum(["latn", "bn"]).nullable().optional(),
  updatedAt: z.string().optional(),
});

export function customerPrefsDocKey(customerId: string): string {
  return `customers.prefs.${customerId}`;
}

/** The customer's saved preferences. Never throws — corrupt = empty. */
export async function loadCustomerPreferences(customerId: string): Promise<CustomerPreferences> {
  try {
    const row = await prisma.setting.findUnique({ where: { key: customerPrefsDocKey(customerId) } });
    if (!row || row.valueEncrypted) return EMPTY_CUSTOMER_PREFERENCES;
    const parsed = preferencesDocSchema.safeParse(JSON.parse(row.value));
    if (!parsed.success) return EMPTY_CUSTOMER_PREFERENCES;
    return {
      locale: parsed.data.locale ?? null,
      themeId: parsed.data.themeId ?? null,
      numerals: parsed.data.numerals ?? null,
      updatedAt: parsed.data.updatedAt ?? null,
    };
  } catch {
    return EMPTY_CUSTOMER_PREFERENCES;
  }
}

/** Replace the customer's preferences doc (last write wins — see the
 *  sync contract above). Throws on DB failure. */
export async function saveCustomerPreferences(
  customerId: string,
  prefs: { locale: Locale | null; themeId: string | null; numerals: NumeralScript | null },
): Promise<CustomerPreferences> {
  const saved: CustomerPreferences = { ...prefs, updatedAt: new Date().toISOString() };
  const key = customerPrefsDocKey(customerId);
  const value = JSON.stringify({
    locale: saved.locale,
    themeId: saved.themeId,
    numerals: saved.numerals,
    updatedAt: saved.updatedAt,
  });
  const docUpsert = prisma.setting.upsert({
    where: { key },
    create: {
      key,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "general",
      description: "Customer account preferences document (JSON, doc 36 A2) — Setting doc store, not a Customer column",
      updatedById: customerId,
    },
    update: { value, valueEncrypted: false, updatedById: customerId },
  });
  // Language wave L1 (audit 03 F4): Customer.locale mirrors the
  // saved account preference so comms addressing the customer
  // directly (not via an order) use the same language. Written in
  // the SAME transaction as the doc — a failure reports 503 rather
  // than leaving the two stores disagreeing. A null locale (never
  // saved / cleared) leaves the column at its order-derived value.
  if (prefs.locale !== null) {
    await prisma.$transaction([
      docUpsert,
      prisma.customer.update({
        where: { id: customerId },
        data: { locale: prefs.locale },
      }),
    ]);
  } else {
    await docUpsert;
  }
  invalidateSettingCache(key);
  return saved;
}

/** Validate an untrusted PUT body into a preferences triple. */
export function parseCustomerPreferencesBody(body: unknown): { locale: Locale | null; themeId: string | null; numerals: NumeralScript | null } | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = body as Record<string, unknown>;
  const localeRaw = raw.locale ?? null;
  if (localeRaw !== null && !isLocale(localeRaw)) return null;
  const themeRaw = raw.themeId ?? null;
  if (themeRaw !== null && (typeof themeRaw !== "string" || themeRaw.length > 128)) return null;
  const numeralsRaw = raw.numerals ?? null;
  if (numeralsRaw !== null && numeralsRaw !== "latn" && numeralsRaw !== "bn") return null;
  return {
    locale: localeRaw as Locale | null,
    themeId: themeRaw as string | null,
    numerals: numeralsRaw as NumeralScript | null,
  };
}
