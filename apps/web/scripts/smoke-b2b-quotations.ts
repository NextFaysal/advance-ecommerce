/**
 * W3 smoke — staff quotation rules (pure, no DB).
 * B2B full-ready programme, 2026-12-11 (audit §3 High #4 + #7).
 *
 *   cd apps/web && ./node_modules/.bin/tsx scripts/smoke-b2b-quotations.ts
 *
 * Asserts the staff transition matrix (ACCEPTED/CONVERTED never
 * staff-settable), line validation (zero/negative/float price, qty,
 * duplicates, total cap), sendable-line checks, and validity dates.
 * The DB journey (RFQ -> re-price -> send) is
 * scripts/b2b-quotation-pilot.ts.
 */
import {
  isBuyerOrSystemOnlyStatus,
  isIsoDateString,
  quotationLinesTotalPoisha,
  sendableLineProblems,
  staffQuotationTransition,
  validateQuotationLineInputs,
  validityDateFrom,
  QUOTATION_STATUSES,
} from "../app/api/v1/admin/b2b/quotations/quotation-rules";
import type { QuotationStatus } from "../src/b2b/types";

let failures = 0;
let checks = 0;
function check(label: string, actual: unknown, expected: unknown) {
  checks += 1;
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: actual=${String(actual)} expected=${String(expected)}`);
}

// --- Transition matrix: the full 6x6 staff table ---
const EXPECTED: Record<QuotationStatus, QuotationStatus[]> = {
  DRAFT: ["SENT", "REJECTED", "EXPIRED"],
  SENT: ["DRAFT", "REJECTED", "EXPIRED"],
  ACCEPTED: [],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED: [],
};
for (const from of QUOTATION_STATUSES) {
  for (const to of QUOTATION_STATUSES) {
    check(
      `staff ${from} -> ${to}`,
      staffQuotationTransition(from, to),
      EXPECTED[from].includes(to),
    );
  }
}
check("ACCEPTED is buyer-only", isBuyerOrSystemOnlyStatus("ACCEPTED"), true);
check("CONVERTED is convert-only", isBuyerOrSystemOnlyStatus("CONVERTED"), true);
check("SENT is staff-settable", isBuyerOrSystemOnlyStatus("SENT"), false);

// --- Line validation ---
const good = validateQuotationLineInputs([
  { variantId: "v1", quantity: 10, unitPricePoisha: 45000 },
  { variantId: "v2", quantity: 1, unitPricePoisha: 100 },
]);
check("valid lines accepted", good.ok, true);
check(
  "valid lines total",
  good.ok ? quotationLinesTotalPoisha(good.lines) : -1,
  450100,
);
for (const [label, lines] of [
  ["zero price refused", [{ variantId: "v1", quantity: 1, unitPricePoisha: 0 }]],
  ["negative price refused", [{ variantId: "v1", quantity: 1, unitPricePoisha: -5 }]],
  ["float price refused", [{ variantId: "v1", quantity: 1, unitPricePoisha: 10.5 }]],
  ["zero qty refused", [{ variantId: "v1", quantity: 0, unitPricePoisha: 100 }]],
  ["float qty refused", [{ variantId: "v1", quantity: 1.5, unitPricePoisha: 100 }]],
  ["missing variant refused", [{ quantity: 1, unitPricePoisha: 100 }]],
  ["empty lines refused", []],
  ["non-array refused", "nope"],
  [
    "duplicate variant refused",
    [
      { variantId: "v1", quantity: 1, unitPricePoisha: 100 },
      { variantId: "v1", quantity: 2, unitPricePoisha: 100 },
    ],
  ],
  [
    "over-cap total refused",
    [{ variantId: "v1", quantity: 1_000_000, unitPricePoisha: 100_000 }],
  ],
] as const) {
  check(label, validateQuotationLineInputs(lines).ok, false);
}

// --- Sendable stored lines (RFQ zero-price snapshot) ---
check(
  "zero-price RFQ line not sendable",
  sendableLineProblems([
    { variantId: "v1", sku: "SKU-1", productName: "P", quantity: 5, unitPricePoisha: 0 },
  ]).length,
  1,
);
check(
  "priced lines sendable",
  sendableLineProblems([
    { variantId: "v1", sku: "SKU-1", productName: "P", quantity: 5, unitPricePoisha: 100 },
  ]).length,
  0,
);
check("no lines not sendable", sendableLineProblems([]).length, 1);

// --- Validity dates ---
check("today + 7 days", validityDateFrom("2026-12-11", 7), "2026-12-18");
check("month rollover", validityDateFrom("2026-12-30", 7), "2027-01-06");
check("1 day minimum", validityDateFrom("2026-12-11", 1), "2026-12-12");
check("90 day maximum", validityDateFrom("2026-12-11", 90), "2027-03-11");
check("0 days refused", validityDateFrom("2026-12-11", 0), null);
check("91 days refused", validityDateFrom("2026-12-11", 91), null);
check("float days refused", validityDateFrom("2026-12-11", 1.5), null);
check("iso date ok", isIsoDateString("2026-12-11"), true);
check("impossible date refused", isIsoDateString("2026-02-30"), false);
check("datetime refused", isIsoDateString("2026-12-11T00:00:00Z"), false);

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
