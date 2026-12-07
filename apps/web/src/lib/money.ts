/**
 * Money — immutable integer-poisha value object (OOP pilot P1).
 *
 * THE DISCIPLINE (mirrors src/lib/quantity.ts, which governs the
 * quantity side of the same multiplications):
 *
 *  - STORAGE / WIRE: money is ALWAYS integer poisha (BDT minor unit),
 *    as a plain number, everywhere outside this module — DB columns,
 *    API payloads, breakdown objects. `Money` exists only INSIDE a
 *    calculation: wrap at the seam with `Money.fromPoisha()`, unwrap
 *    with `.toPoisha()` at the boundary. External shapes never change.
 *  - CONSTRUCTION: the amount must be a finite SAFE integer. A float,
 *    NaN, Infinity, or an out-of-range value throws immediately —
 *    money bugs should fail loudly at the line that creates them,
 *    not surface as a silently wrong total three stages later.
 *  - EXACT OPS: add / subtract / negate / abs / comparisons never
 *    round; integer arithmetic on safe integers is exact, and an
 *    overflow past the safe range throws at construction of the
 *    result instead of going imprecise.
 *  - ROUNDING (the only places a fraction can appear, one rule each):
 *      multiply(factor)      — integer factor: exact. Fractional
 *                              factor: round HALF-UP (ties toward
 *                              +Infinity, i.e. Math.round semantics —
 *                              the same rule the legacy pricing code
 *                              used for tax).
 *      timesQuantity(qty)    — THE platform line-total rule, delegated
 *                              to lineTotalPoisha() in quantity.ts:
 *                              roundHalfUp(unitPrice × qtyMilli / 1000),
 *                              a single rounding at the line level.
 *                              Fractional (weighted-grocery) quantities
 *                              are supported exactly as there.
 *      percent(p, rounding)  — amount × p / 100. Default "half-up"
 *                              (Math.round). "floor" exists for the
 *                              coupon stage, whose legacy rule is
 *                              Math.floor — see marketing/coupon.ts.
 *      percentBps(bps, ...)  — amount × bps / 10000, same rounding
 *                              modes; with integer bps the product is
 *                              an exact integer before the division,
 *                              so "half-up" is byte-identical to the
 *                              legacy `Math.round(x * bps / 10000)`
 *                              tax computation in checkout/pricing.
 *      allocate(count)       — split into `count` parts that sum
 *                              EXACTLY to the original: parts differ
 *                              by at most 1 poisha, the remainder goes
 *                              one poisha at a time to the EARLIEST
 *                              parts; negative amounts split by
 *                              absolute value and re-apply the sign.
 *  - FORMATTING: format() delegates to the platform's single display
 *    formatter, formatBdt() in @advance-ecommerce/validators — the
 *    same "৳1,234.00" rendering every surface uses. It is identical
 *    for both locales by design: Bengali digit conversion is a
 *    display-layer concern applied on top by src/lib/numerals.ts,
 *    never inside money math or storage.
 *
 * This module is pure and import-safe from client components (no
 * server-only dependencies).
 */

import { formatBdt } from "@advance-ecommerce/validators";
import type { Locale } from "@/i18n/locale";
import { lineTotalPoisha, type QtyInput } from "./quantity";

/** Rounding modes for the percent-family operations (see header). */
export type MoneyRounding = "half-up" | "floor";

function assertPoisha(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(
      `Money: ${what} must be a finite integer poisha amount, got ${String(value)}`,
    );
  }
}

function assertFinite(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`Money: ${what} must be a finite number, got ${String(value)}`);
  }
}

function roundWith(raw: number, rounding: MoneyRounding): number {
  return rounding === "floor" ? Math.floor(raw) : Math.round(raw);
}

export class Money {
  private readonly amountPoisha: number;

  private constructor(poisha: number) {
    assertPoisha(poisha, "amount");
    this.amountPoisha = poisha;
    Object.freeze(this);
  }

  /** Wrap an integer poisha amount. Throws on non-integer input. */
  static fromPoisha(poisha: number): Money {
    return new Money(poisha);
  }

  /** Alias of fromPoisha() for terse call sites. */
  static of(poisha: number): Money {
    return new Money(poisha);
  }

  private static readonly ZERO = new Money(0);

  /** The shared zero instance (Money is immutable, so sharing is safe). */
  static zero(): Money {
    return Money.ZERO;
  }

  /** The wrapped integer poisha amount — the ONLY way money leaves a calculation. */
  toPoisha(): number {
    return this.amountPoisha;
  }

  add(other: Money): Money {
    return new Money(this.amountPoisha + other.amountPoisha);
  }

  subtract(other: Money): Money {
    return new Money(this.amountPoisha - other.amountPoisha);
  }

  negate(): Money {
    return new Money(-this.amountPoisha);
  }

  abs(): Money {
    return new Money(Math.abs(this.amountPoisha));
  }

  /**
   * Scale by a plain numeric factor. Integer factors are exact;
   * fractional factors round half-up (see header).
   */
  multiply(factor: number): Money {
    assertFinite(factor, "multiply factor");
    if (Number.isInteger(factor)) return new Money(this.amountPoisha * factor);
    return new Money(Math.round(this.amountPoisha * factor));
  }

  /**
   * Line total for a (possibly fractional) quantity — the platform
   * line-total rule from src/lib/quantity.ts, single rounding at the
   * line level. `Money.of(unitPrice).timesQuantity(qty)` is exactly
   * `lineTotalPoisha(unitPrice, qty)` as a Money.
   */
  timesQuantity(quantity: QtyInput): Money {
    return new Money(lineTotalPoisha(this.amountPoisha, quantity));
  }

  /** p percent of this amount (p may be fractional, e.g. 7.5). */
  percent(p: number, rounding: MoneyRounding = "half-up"): Money {
    assertFinite(p, "percent");
    return new Money(roundWith((this.amountPoisha * p) / 100, rounding));
  }

  /** bps basis points of this amount (500 = 5%). Integer bps is exact before rounding. */
  percentBps(bps: number, rounding: MoneyRounding = "half-up"): Money {
    assertFinite(bps, "percentBps");
    return new Money(roundWith((this.amountPoisha * bps) / 10000, rounding));
  }

  /**
   * Split into `count` parts summing EXACTLY to this amount; the
   * remainder is distributed one poisha at a time to the earliest
   * parts (see header).
   */
  allocate(count: number): Money[] {
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw new RangeError(`Money: allocate count must be a positive integer, got ${String(count)}`);
    }
    const sign = this.amountPoisha < 0 ? -1 : 1;
    const abs = Math.abs(this.amountPoisha);
    const base = Math.floor(abs / count);
    const remainder = abs % count;
    const parts: Money[] = [];
    for (let i = 0; i < count; i += 1) {
      parts.push(new Money(sign * (base + (i < remainder ? 1 : 0))));
    }
    return parts;
  }

  equals(other: Money): boolean {
    return this.amountPoisha === other.amountPoisha;
  }

  /** -1 / 0 / 1, like cmpQty in quantity.ts. */
  compareTo(other: Money): number {
    if (this.amountPoisha < other.amountPoisha) return -1;
    if (this.amountPoisha > other.amountPoisha) return 1;
    return 0;
  }

  isZero(): boolean {
    return this.amountPoisha === 0;
  }

  isNegative(): boolean {
    return this.amountPoisha < 0;
  }

  isPositive(): boolean {
    return this.amountPoisha > 0;
  }

  min(other: Money): Money {
    return this.amountPoisha <= other.amountPoisha ? this : other;
  }

  max(other: Money): Money {
    return this.amountPoisha >= other.amountPoisha ? this : other;
  }

  /**
   * Display string via the platform's formatBdt() (see header). The
   * locale is accepted for symmetry with src/lib/format-date.ts; the
   * rendering is currently identical for "bn" and "en" because digit
   * localisation lives in the numerals display layer.
   */
  format(locale: Locale = "bn"): string {
    void locale;
    return formatBdt(this.amountPoisha);
  }
}
