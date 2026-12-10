/**
 * Vendor application note parser (Phase 7) — pure, import-free.
 *
 * The public /sell intake (app/api/v1/public/vendor-applications)
 * packs the bilingual shop description and the payout METHOD into
 * VendorApplication.note as labelled lines, because the application
 * row has no description/payout columns:
 *
 *   Shop description (bn): <text>
 *   Shop description (en): <text>
 *   Payout method: BKASH (account details to be collected after approval)
 *   Source: public /sell application
 *
 * Approval used to copy the whole note to Vendor.applicationNote and
 * leave descriptionBn/descriptionEn/payoutMethod blank, so an
 * approved shop launched with an empty public description until the
 * vendor re-typed it in the portal. parseApplicationNote extracts
 * the labelled fields so approval can populate the real Vendor
 * columns; anything unparseable (staff-recorded free-text notes,
 * multi-line descriptions whose continuation lines carry no label)
 * simply yields no field for that line and the note itself is still
 * preserved verbatim on applicationNote — nothing is lost.
 *
 * Payout: only BKASH / NAGAD / BANK are copied — those are the
 * methods every payout surface accepts (src/vendors/payouts.ts).
 * OTHER (offered on the public form) is deliberately NOT written to
 * payoutMethod, where it would be an unpayable value; it stays
 * readable in the preserved note for staff to resolve with the
 * vendor. No account number is ever parsed — none is collected
 * publicly.
 */

export interface ParsedApplicationNote {
  descriptionBn: string | null;
  descriptionEn: string | null;
  payoutMethod: "BKASH" | "NAGAD" | "BANK" | null;
}

const DESCRIPTION_BN_PREFIX = "Shop description (bn):";
const DESCRIPTION_EN_PREFIX = "Shop description (en):";
const PAYOUT_PREFIX = "Payout method:";
const MAX_DESCRIPTION_LENGTH = 1000;

function cleanDescription(raw: string): string | null {
  const value = raw.trim().slice(0, MAX_DESCRIPTION_LENGTH).trim();
  return value === "" ? null : value;
}

export function parseApplicationNote(
  note: string | null | undefined,
): ParsedApplicationNote {
  const parsed: ParsedApplicationNote = {
    descriptionBn: null,
    descriptionEn: null,
    payoutMethod: null,
  };
  if (!note) return parsed;
  for (const line of note.split(/\r?\n/)) {
    const trimmed = line.trim();
    // First labelled occurrence wins: the intake writes each label
    // once, in order, so a later look-alike line inside free text
    // can never override the real field.
    if (parsed.descriptionBn === null && trimmed.startsWith(DESCRIPTION_BN_PREFIX)) {
      parsed.descriptionBn = cleanDescription(
        trimmed.slice(DESCRIPTION_BN_PREFIX.length),
      );
    } else if (
      parsed.descriptionEn === null &&
      trimmed.startsWith(DESCRIPTION_EN_PREFIX)
    ) {
      parsed.descriptionEn = cleanDescription(
        trimmed.slice(DESCRIPTION_EN_PREFIX.length),
      );
    } else if (parsed.payoutMethod === null && trimmed.startsWith(PAYOUT_PREFIX)) {
      const method = trimmed
        .slice(PAYOUT_PREFIX.length)
        .trim()
        .split(/\s+/)[0]
        ?.toUpperCase();
      if (method === "BKASH" || method === "NAGAD" || method === "BANK") {
        parsed.payoutMethod = method;
      }
    }
  }
  return parsed;
}
