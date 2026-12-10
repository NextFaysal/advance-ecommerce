/**
 * Vendor profile self-edit (Phase 4).
 * GET   — own profile (portal read).
 * PATCH — shop name, logo, slug, description bn/en, address
 *         (line/district/division), payout method/account.
 * Gates: profile fields need the portal flag (onboarding); changing
 * the PAYOUT method/account is a money write and additionally
 * requires module.multi_vendor.
 * Slug rules: lowercase [a-z0-9-], 3–48 chars, reserved words
 * refused, unique across vendors, and a 30-day cooldown between
 * changes (history in the `vendors.slug_changes` Setting document —
 * the Vendor row has no slugChangedAt column; first set is free).
 * The old slug is NOT redirected (no redirect table for vendor
 * slugs) — the response says so plainly via slugChanged.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { isVendorPortalMoneyEnabled } from "@/vendors/portal-auth";
import { ERR, requireVendor, vendorError, type VendorRow } from "../_lib";

export const dynamic = "force-dynamic";

const SLUG_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const RESERVED_SLUGS = new Set([
  "admin", "api", "vendor", "vendors", "shop", "store", "login",
  "apply", "register", "account", "cart", "checkout", "products",
  "category", "search", "support", "help", "about", "official",
]);
const SLUG_HISTORY_KEY = "vendors.slug_changes";

function profileView(v: VendorRow) {
  return {
    id: v.id,
    shopName: v.name,
    ownerName: v.ownerName,
    slug: v.slug,
    logoUrl: v.logoUrl,
    descriptionBn: v.descriptionBn,
    descriptionEn: v.descriptionEn,
    addressLine: v.addressLine,
    district: v.district,
    division: v.division,
    payoutMethod: v.payoutMethod,
    payoutAccountNote: v.payoutAccountNote,
    status: v.status,
    kycStatus: v.kycStatus,
    commissionBps: v.commissionBps,
  };
}

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  return NextResponse.json({
    data: { profile: profileView(gate.vendor) },
    meta: { persistence: "database" },
  });
}

const patchSchema = z.object({
  shopName: z.string().trim().min(2).max(120).optional(),
  logoUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (v) => v === "" || /^https?:\/\/\S+$/i.test(v) || (v.startsWith("/") && !v.startsWith("//")),
      "logo URL must be http(s) or root-relative",
    )
    .refine((v) => !v.includes("/api/v1/media/private/"), "private media cannot be a logo")
    .optional()
    .nullable(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug: lowercase letters, digits, hyphens")
    .min(3)
    .max(48)
    .optional(),
  descriptionBn: z.string().trim().max(2000).optional().nullable(),
  descriptionEn: z.string().trim().max(2000).optional().nullable(),
  addressLine: z.string().trim().max(300).optional().nullable(),
  district: z.string().trim().max(80).optional().nullable(),
  division: z.string().trim().max(80).optional().nullable(),
  payoutMethod: z.enum(["BKASH", "NAGAD", "BANK"]).optional().nullable(),
  payoutAccountNote: z.string().trim().max(200).optional().nullable(),
});

type SlugHistory = Record<string, { lastChangedAt: string; previous: string[] }>;

async function loadSlugHistory(): Promise<SlugHistory> {
  const row = await prisma.setting.findUnique({ where: { key: SLUG_HISTORY_KEY } });
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as SlugHistory) : {};
  } catch {
    return {};
  }
}

export async function PATCH(req: Request) {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return ERR.invalid("প্রোফাইলের তথ্য সঠিক নয়।", "Invalid profile details.", parsed.error.issues);
  }
  const input = parsed.data;
  const vendor = gate.vendor;

  const payoutChanged =
    (input.payoutMethod !== undefined && input.payoutMethod !== vendor.payoutMethod) ||
    (input.payoutAccountNote !== undefined &&
      (input.payoutAccountNote || null) !== vendor.payoutAccountNote);
  if (payoutChanged && !isVendorPortalMoneyEnabled()) {
    return ERR.moneyLocked();
  }

  let slugChanged = false;
  if (input.slug !== undefined && input.slug !== vendor.slug) {
    if (RESERVED_SLUGS.has(input.slug)) {
      return vendorError(
        "SLUG_RESERVED",
        "এই ঠিকানা (slug) সংরক্ষিত — অন্য একটি বেছে নিন।",
        "That slug is reserved — choose another.",
        422,
      );
    }
    const clash = await prisma.vendor.findFirst({
      where: { slug: input.slug, id: { not: vendor.id }, deletedAt: null },
      select: { id: true },
    });
    if (clash) {
      return vendorError(
        "SLUG_TAKEN",
        "এই ঠিকানা (slug) অন্য দোকান ব্যবহার করছে — অন্য একটি বেছে নিন।",
        "That slug is already used by another shop — choose another.",
        409,
      );
    }
    if (vendor.slug) {
      const history = await loadSlugHistory();
      const last = history[vendor.id]?.lastChangedAt;
      if (last && Date.now() - Date.parse(last) < SLUG_COOLDOWN_MS) {
        const nextAt = new Date(Date.parse(last) + SLUG_COOLDOWN_MS).toISOString();
        return vendorError(
          "SLUG_COOLDOWN",
          `দোকানের ঠিকানা ৩০ দিনে একবার বদলানো যায় — আবার বদলাতে পারবেন ${nextAt.slice(0, 10)} থেকে।`,
          `The shop slug can change once every 30 days — next change allowed from ${nextAt.slice(0, 10)}.`,
          429,
          { nextChangeAt: nextAt },
        );
      }
    }
    slugChanged = true;
  }

  const updated = await prisma.vendor.update({
    where: { id: vendor.id },
    data: {
      ...(input.shopName !== undefined ? { name: input.shopName } : {}),
      ...(input.logoUrl !== undefined ? { logoUrl: input.logoUrl || null } : {}),
      ...(slugChanged ? { slug: input.slug } : {}),
      ...(input.descriptionBn !== undefined ? { descriptionBn: input.descriptionBn || null } : {}),
      ...(input.descriptionEn !== undefined ? { descriptionEn: input.descriptionEn || null } : {}),
      ...(input.addressLine !== undefined ? { addressLine: input.addressLine || null } : {}),
      ...(input.district !== undefined ? { district: input.district || null } : {}),
      ...(input.division !== undefined ? { division: input.division || null } : {}),
      ...(input.payoutMethod !== undefined ? { payoutMethod: input.payoutMethod } : {}),
      ...(input.payoutAccountNote !== undefined
        ? { payoutAccountNote: input.payoutAccountNote || null }
        : {}),
    },
  });

  if (slugChanged && vendor.slug) {
    const history = await loadSlugHistory();
    const entry = history[vendor.id] ?? { lastChangedAt: "", previous: [] };
    entry.previous = [...entry.previous, vendor.slug].slice(-10);
    entry.lastChangedAt = new Date().toISOString();
    history[vendor.id] = entry;
    await prisma.setting.upsert({
      where: { key: SLUG_HISTORY_KEY },
      create: {
        key: SLUG_HISTORY_KEY,
        value: JSON.stringify(history),
        valueEncrypted: false,
        isPublic: false,
        category: "general",
        description: "Vendor slug change history / cooldown (JSON, Phase 4)",
        updatedById: vendor.id,
      },
      update: { value: JSON.stringify(history), updatedById: vendor.id },
    }).catch(() => {});
  }

  return NextResponse.json({
    data: { profile: profileView(updated), slugChanged },
    meta: { persistence: "database" },
  });
}
