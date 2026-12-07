/**
 * Shared DISPLAY date/time formatting (Optimization wave O3).
 *
 * Before this module, ~30 admin/storefront files each carried a local
 * `formatDate` / `fmtDate` / `formatTime` copy — near-identical wrappers
 * around Intl.DateTimeFormat with small, deliberate differences (some
 * pin Asia/Dhaka, some intentionally use the runtime-local zone, some
 * fall back to "—", others echo the raw input). Those differences are
 * preserved here as explicit options so migrating a call site never
 * changes what a page renders for valid input:
 *
 *   - `timeZone` defaults differ per function on purpose (see below);
 *     pass `timeZone: null` to omit the zone exactly like the legacy
 *     copies that never set one.
 *   - `fallback` is what null / undefined / unparseable input renders
 *     (default "—"; a few legacy copies echoed the raw input instead).
 *
 * Display only — calendar/day-boundary reasoning stays in
 * src/lib/dhaka-date.ts, and the string-table relative-age helpers
 * (orders list-helpers `orderAgeLabel`, security-sessions `relative`)
 * stay local because their wording comes from page string tables, not
 * from Intl.
 */

import { intlLocale, type Locale } from "@/i18n/locale";

export type DisplayDateInput = string | Date | null | undefined;

const DHAKA = "Asia/Dhaka";
const DEFAULT_FALLBACK = "—";

function toValidDate(input: DisplayDateInput): Date | null {
  if (input === null || input === undefined) return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type DisplayDateTimeVariant =
  /** { dateStyle: "medium", timeStyle: "short" } — the dominant admin pattern. */
  | "medium-short"
  /** { dateStyle: "medium", timeStyle: "medium" } — admin queues page. */
  | "medium-medium"
  /** { day, month: "short", hour, minute } — inbox / tickets timestamps. */
  | "compact"
  /** compact + year — bd-tools / security-session absolute times. */
  | "compact-year"
  /** No style fields at all — the Intl default date-time rendering (orders advance panel). */
  | "plain";

export interface DisplayDateTimeOptions {
  variant?: DisplayDateTimeVariant;
  /** Default "Asia/Dhaka"; `null` omits the zone (runtime-local), matching legacy copies that never set one. */
  timeZone?: string | null;
  /** Rendered for null / undefined / unparseable input. Default "—". */
  fallback?: string;
}

const DATETIME_VARIANTS: Record<DisplayDateTimeVariant, Intl.DateTimeFormatOptions> = {
  "medium-short": { dateStyle: "medium", timeStyle: "short" },
  "medium-medium": { dateStyle: "medium", timeStyle: "medium" },
  compact: { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" },
  "compact-year": {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  // Date.prototype.toLocaleString() with no options resolves to these
  // field defaults (an empty options bag in the DateTimeFormat
  // constructor would render the DATE ONLY — not the same thing).
  plain: {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  },
};

/** Localised date + time for display, e.g. "7 Dec 2026, 3:04 pm". */
export function formatDisplayDateTime(
  input: DisplayDateInput,
  locale: Locale,
  options: DisplayDateTimeOptions = {},
): string {
  const d = toValidDate(input);
  if (d === null) return options.fallback ?? DEFAULT_FALLBACK;
  const timeZone = options.timeZone === undefined ? DHAKA : options.timeZone;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...DATETIME_VARIANTS[options.variant ?? "medium-short"],
    ...(timeZone === null ? {} : { timeZone }),
  }).format(d);
}

export type DisplayDateVariant =
  /** { dateStyle: "medium" } — account pages / order dates. */
  | "medium"
  /** { day: "numeric", month: "long", year: "numeric" } — reviews / boxes. */
  | "long"
  /** { day: "2-digit", month: "short", year: "numeric" } — orders list-helpers. */
  | "short"
  /** No style fields at all — the Intl default date rendering (remittance / vendor). */
  | "plain";

export interface DisplayDateOptions {
  variant?: DisplayDateVariant;
  /** Default: omitted (runtime-local zone), matching most legacy date-only copies; pass "Asia/Dhaka" where the legacy copy pinned it. */
  timeZone?: string | null;
  /** Rendered for null / undefined / unparseable input. Default "—". */
  fallback?: string;
}

const DATE_VARIANTS: Record<DisplayDateVariant, Intl.DateTimeFormatOptions> = {
  medium: { dateStyle: "medium" },
  long: { day: "numeric", month: "long", year: "numeric" },
  short: { day: "2-digit", month: "short", year: "numeric" },
  plain: {},
};

/** Localised date only for display, e.g. "7 Dec 2026". */
export function formatDisplayDate(
  input: DisplayDateInput,
  locale: Locale,
  options: DisplayDateOptions = {},
): string {
  const d = toValidDate(input);
  if (d === null) return options.fallback ?? DEFAULT_FALLBACK;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...DATE_VARIANTS[options.variant ?? "medium"],
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  }).format(d);
}
