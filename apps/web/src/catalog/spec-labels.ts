/**
 * Variant attribute KEY labels (wave D2, 2026-12-29).
 *
 * Variant attributes are a single-field merchant map
 * ({ color: "Warm White" }) — there are no labelBn/labelEn fields, so
 * the raw key used to render verbatim in both modes ("color" on the
 * Bangla PDP specs table and variant chips). Known attribute names
 * now follow the active locale; unknown merchant keys pass through
 * untouched. VALUES stay merchant data and are never translated here.
 */
import type { Locale } from "@/i18n/locale";

/** Canonical pairs: [english, bangla]. Matching is case/space-insensitive. */
const KNOWN_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["Colour", "রং"],
  ["Color", "রং"],
  ["Size", "সাইজ"],
  ["Material", "উপাদান"],
  ["Fabric", "কাপড়"],
  ["Weight", "ওজন"],
  ["Length", "দৈর্ঘ্য"],
  ["Width", "প্রস্থ"],
  ["Height", "উচ্চতা"],
  ["Capacity", "ধারণক্ষমতা"],
  ["Volume", "পরিমাণ"],
  ["Quantity", "পরিমাণ"],
  ["Pack Size", "প্যাকের সাইজ"],
  ["Brand", "ব্র্যান্ড"],
  ["Model", "মডেল"],
  ["Type", "ধরন"],
  ["Style", "স্টাইল"],
  ["Pattern", "প্যাটার্ন"],
  ["Gender", "লিঙ্গ"],
  ["Age", "বয়স"],
  ["Flavor", "স্বাদ"],
  ["Flavour", "স্বাদ"],
  ["Scent", "সুগন্ধ"],
  ["Warranty", "ওয়ারেন্টি"],
  ["Origin", "উৎপত্তি"],
  ["Unit", "একক"],
];

function normalizeKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

const BY_ENGLISH = new Map(KNOWN_KEYS.map(([en, bn]) => [normalizeKey(en), bn]));
const BY_BANGLA = new Map(KNOWN_KEYS.map(([en, bn]) => [normalizeKey(bn), en]));

/** Display label for a merchant attribute key in the active locale. */
export function specKeyLabel(key: string, locale: Locale): string {
  const normalized = normalizeKey(key);
  if (locale === "bn") return BY_ENGLISH.get(normalized) ?? key;
  return BY_BANGLA.get(normalized) ?? key;
}
