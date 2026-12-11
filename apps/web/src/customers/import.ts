/**
 * CRM programme W2 — customer CSV import.
 *
 * Columns (header aliases accepted): name, phone (required, BD
 * number in any local format), email, tags (`;` or `|` separated),
 * birthDate (YYYY-MM-DD), district, address, division, upazila,
 * consent_sms / consent_email / consent_whatsapp (yes/no).
 *
 * Two modes share ONE analysis so the preview can never disagree
 * with the commit:
 *  - dry-run: willCreate / willUpdate / duplicatesInFile / invalid
 *    (each with reasons), nothing written.
 *  - commit: upsert by normalized phone. Non-empty import values
 *    win for name/email/birthDate; empty cells never erase stored
 *    data; tags are unioned; consent cells (when present) set the
 *    channel flags with source "import" + timestamp; an address row
 *    is created only when the customer has none. New rows are born
 *    with a referral code like every other create path.
 * Counts are always the real analysed/written numbers.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { parseCsv } from "@/catalog/import";
import { createCustomerWithReferralCode } from "@/loyalty/referral-code";
import { normalizeTags, parseBirthDate } from "./admin-core";

export const IMPORT_ROW_CAP = 5000;
const PREVIEW_ROW_CAP = 200;

export interface ImportRowPreview {
  row: number; // 1-based data row number (header excluded)
  phone: string | null;
  name: string;
  action: "create" | "update" | "duplicate" | "invalid";
  reasons: string[];
}

export interface ImportAnalysis {
  totalRows: number;
  willCreate: number;
  willUpdate: number;
  duplicatesInFile: number;
  invalid: number;
  rows: ImportRowPreview[];
  rowsTruncated: boolean;
}

interface ParsedRow {
  row: number;
  name: string;
  phone: string | null;
  email: string;
  tags: string[];
  birthDate: Date | null;
  birthDateProvided: boolean;
  district: string;
  division: string;
  upazila: string;
  addressLine: string;
  consent: { sms?: boolean; email?: boolean; whatsapp?: boolean };
  reasons: string[];
}

function pick(row: Record<string, string>, aliases: string[]): string {
  for (const key of aliases) {
    const v = (row[key] ?? "").trim();
    if (v !== "") return v;
  }
  return "";
}

function parseConsent(value: string): boolean | undefined | "invalid" {
  const v = value.trim().toLowerCase();
  if (v === "") return undefined;
  if (["yes", "y", "true", "1"].includes(v)) return true;
  if (["no", "n", "false", "0"].includes(v)) return false;
  return "invalid";
}

function parseRows(csv: string): { rows: ParsedRow[]; headerError?: string } {
  const table = parseCsv(csv);
  if (table.headers.length === 0) return { rows: [], headerError: "CSV is empty." };
  const hasPhone = table.headers.some((h) =>
    ["phone", "mobile", "mobile_number", "phone_number"].includes(h),
  );
  if (!hasPhone) {
    return { rows: [], headerError: "CSV needs a phone column (name,phone,email,tags,birthDate,district,address)." };
  }
  const rows: ParsedRow[] = table.rows.slice(0, IMPORT_ROW_CAP).map((row, i) => {
    const reasons: string[] = [];
    const rawPhone = pick(row, ["phone", "mobile", "mobile_number", "phone_number"]);
    const phone = rawPhone ? normalizeBdPhone(rawPhone) : null;
    if (!rawPhone) reasons.push("phone is required");
    else if (phone === null) reasons.push(`invalid BD phone: ${rawPhone}`);

    const email = pick(row, ["email", "e_mail"]);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      reasons.push(`invalid email: ${email}`);
    }

    const birthRaw = pick(row, ["birthdate", "birth_date", "dob", "date_of_birth"]);
    let birthDate: Date | null = null;
    if (birthRaw) {
      const bd = parseBirthDate(birthRaw);
      if ("error" in bd) reasons.push(`invalid birthDate: ${birthRaw} (use YYYY-MM-DD)`);
      else birthDate = bd.date;
    }

    const consent: ParsedRow["consent"] = {};
    const consentCols: Array<[keyof ParsedRow["consent"], string[]]> = [
      ["sms", ["consent_sms", "sms_consent", "marketing_sms"]],
      ["email", ["consent_email", "email_consent", "marketing_email"]],
      ["whatsapp", ["consent_whatsapp", "whatsapp_consent", "marketing_whatsapp"]],
    ];
    for (const [channel, aliases] of consentCols) {
      const parsed = parseConsent(pick(row, aliases));
      if (parsed === "invalid") reasons.push(`invalid consent_${channel} value (use yes/no)`);
      else if (parsed !== undefined) consent[channel] = parsed;
    }

    return {
      row: i + 1,
      name: pick(row, ["name", "customer_name", "full_name"]),
      phone,
      email,
      tags: normalizeTags(
        pick(row, ["tags", "tag"]).split(/[;|]/).map((t) => t.trim()),
      ),
      birthDate,
      birthDateProvided: birthRaw !== "",
      district: pick(row, ["district"]),
      division: pick(row, ["division"]),
      upazila: pick(row, ["upazila"]),
      addressLine: pick(row, ["address", "address_line", "addressline"]),
      consent,
      reasons,
    };
  });
  return { rows };
}

async function analyse(csv: string): Promise<{
  analysis: ImportAnalysis;
  parsed: ParsedRow[];
  allPreviews: ImportRowPreview[];
  existingByPhone: Map<string, { id: string; name: string; email: string | null; tags: string[] }>;
  headerError?: string;
  totalInFile: number;
}> {
  const { rows: parsed, headerError } = parseRows(csv);
  const totalInFile = parseCsv(csv).rows.length;
  const phones = [...new Set(parsed.map((r) => r.phone).filter((p): p is string => p !== null))];
  const existing = phones.length
    ? await prisma.customer.findMany({
        where: { phone: { in: phones } },
        select: { id: true, phone: true, name: true, email: true, tags: true, deletedAt: true },
      })
    : [];
  const existingByPhone = new Map(
    existing
      .filter((c) => c.deletedAt === null)
      .map((c) => [c.phone, { id: c.id, name: c.name, email: c.email, tags: c.tags }]),
  );
  const deletedPhones = new Set(existing.filter((c) => c.deletedAt !== null).map((c) => c.phone));

  const seen = new Set<string>();
  const previews: ImportRowPreview[] = [];
  let willCreate = 0;
  let willUpdate = 0;
  let duplicatesInFile = 0;
  let invalid = 0;

  for (const r of parsed) {
    const reasons = [...r.reasons];
    let action: ImportRowPreview["action"];
    if (r.phone !== null && seen.has(r.phone)) {
      action = "duplicate";
      reasons.push("same phone appears earlier in this file — first row wins");
      duplicatesInFile++;
    } else {
      if (r.phone !== null) seen.add(r.phone);
      const isExisting = r.phone !== null && existingByPhone.has(r.phone);
      if (r.phone !== null && deletedPhones.has(r.phone)) {
        reasons.push("phone belongs to a deleted/anonymised customer");
      }
      if (!isExisting && r.name === "") reasons.push("name is required for a new customer");
      if (reasons.length > 0) {
        action = "invalid";
        invalid++;
      } else if (isExisting) {
        action = "update";
        willUpdate++;
      } else {
        action = "create";
        willCreate++;
      }
    }
    previews.push({ row: r.row, phone: r.phone, name: r.name, action, reasons });
  }

  return {
    analysis: {
      totalRows: parsed.length,
      willCreate,
      willUpdate,
      duplicatesInFile,
      invalid,
      rows: previews.slice(0, PREVIEW_ROW_CAP),
      rowsTruncated: previews.length > PREVIEW_ROW_CAP,
    },
    parsed,
    allPreviews: previews,
    existingByPhone,
    headerError,
    totalInFile,
  };
}

export async function dryRunCustomerImport(csv: string): Promise<
  | { ok: true; analysis: ImportAnalysis; totalInFile: number }
  | { ok: false; error: string }
> {
  const { analysis, headerError, totalInFile } = await analyse(csv);
  if (headerError) return { ok: false, error: headerError };
  return { ok: true, analysis, totalInFile };
}

export interface ImportCommitResult extends ImportAnalysis {
  created: number;
  updated: number;
  addressesCreated: number;
}

export async function commitCustomerImport(csv: string): Promise<
  | { ok: true; result: ImportCommitResult; totalInFile: number }
  | { ok: false; error: string }
> {
  const { analysis, parsed, allPreviews, existingByPhone, headerError, totalInFile } = await analyse(csv);
  if (headerError) return { ok: false, error: headerError };

  const actionByRow = new Map(allPreviews.map((r) => [r.row, r.action]));
  const seen = new Set<string>();
  let created = 0;
  let updated = 0;
  let addressesCreated = 0;
  const now = new Date();

  for (const r of parsed) {
    if (r.phone === null) continue;
    const isDuplicate = seen.has(r.phone);
    seen.add(r.phone);
    const action = actionByRow.get(r.row) ?? "invalid";
    void isDuplicate;
    if (action === "duplicate" || action === "invalid") continue;

    const consentData: Record<string, unknown> = {};
    if (r.consent.sms !== undefined) consentData.marketingConsentSms = r.consent.sms;
    if (r.consent.email !== undefined) consentData.marketingConsentEmail = r.consent.email;
    if (r.consent.whatsapp !== undefined) consentData.marketingConsentWhatsapp = r.consent.whatsapp;
    if (Object.keys(consentData).length > 0) {
      consentData.consentSource = "import";
      consentData.consentUpdatedAt = now;
    }

    let customerId: string;
    const existing = existingByPhone.get(r.phone);
    if (existing) {
      const data: Record<string, unknown> = { ...consentData };
      if (r.name !== "") data.name = r.name;
      if (r.email !== "") data.email = r.email;
      if (r.birthDateProvided && r.birthDate) data.birthDate = r.birthDate;
      if (r.tags.length > 0) data.tags = normalizeTags([...existing.tags, ...r.tags]);
      if (Object.keys(data).length > 0) {
        await prisma.customer.update({ where: { id: existing.id }, data: data as never });
      }
      customerId = existing.id;
      updated++;
    } else {
      const row = await createCustomerWithReferralCode(
        {
          name: r.name,
          phone: r.phone,
          email: r.email ? r.email : null,
          tags: r.tags,
          birthDate: r.birthDate,
          ...consentData,
        } as never,
        (data) => prisma.customer.create({ data, select: { id: true } }),
      );
      customerId = row.id;
      created++;
    }

    if (r.addressLine !== "") {
      const addressCount = await prisma.address.count({ where: { customerId } });
      if (addressCount === 0) {
        await prisma.address.create({
          data: {
            customerId,
            division: r.division || r.district,
            district: r.district,
            upazila: r.upazila || r.district,
            addressLine: r.addressLine,
            isDefault: true,
          },
        });
        addressesCreated++;
      }
    }
  }

  return {
    ok: true,
    result: { ...analysis, created, updated, addressesCreated },
    totalInFile,
  };
}
