// Money: integer poisha, kokhono float na.
export function toPoisha(taka: number): number {
  // Fail loudly on non-finite input (audit F6): NaN/Infinity used to
  // flow through as NaN poisha and render as "৳NaN" downstream. The
  // app's Money class throws on the same input; this shared helper
  // now matches it. Existing callers already guard with
  // Number.isFinite before calling, so the throw is unreachable for
  // them — it exists to catch FUTURE unguarded callers.
  if (!Number.isFinite(taka)) {
    throw new RangeError(`toPoisha: taka must be a finite number, got ${String(taka)}`);
  }
  return Math.round(taka * 100);
}

export function fromPoisha(poisha: number): number {
  return poisha / 100;
}

export function formatBdt(poisha: number): string {
  return `৳${(poisha / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
