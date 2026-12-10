/**
 * Back-in-stock DB store — server-only (Prisma).
 *
 * Split from back-in-stock.ts because that module is imported by the
 * client form component; this one is imported only by the public API
 * route. Same contract as InMemoryBackInStockStore, persisted to the
 * BackInStockSignup table.
 *
 * Dedupe: the schema's @@unique([productId, variantId, phone]) cannot
 * dedupe a NULL variantId (Postgres treats NULLs as distinct), so the
 * store checks first and treats a unique violation on the non-null
 * path as the duplicate it is.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { pick, type Locale } from "@/i18n/locale";
import {
  BACK_IN_STOCK_ERRORS,
  backInStockSignupSchema,
  backInStockToPublic,
  type BackInStockSignupInput,
  type SignupResult,
} from "./back-in-stock";
import type { BackInStockSignup, BackInStockSignupPublic } from "./types";

interface BackInStockRow {
  productId: string;
  variantId: string | null;
  phone: string;
  locale: string;
  createdAt: Date;
}

function rowToSignup(row: BackInStockRow): BackInStockSignup {
  return {
    productId: row.productId,
    variantId: row.variantId,
    phone: row.phone,
    locale: row.locale === "en" ? "en" : "bn",
    createdAt: row.createdAt.toISOString(),
  };
}

export class PrismaBackInStockStore {
  async add(input: BackInStockSignupInput, locale: Locale = "bn"): Promise<SignupResult> {
    const errors = pick(locale, BACK_IN_STOCK_ERRORS);
    const parsed = backInStockSignupSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: errors.invalidInfo };
    const phone = normalizeBdPhone(parsed.data.phone);
    if (!phone) return { ok: false, error: errors.invalidPhone };
    const where = {
      productId: parsed.data.productId,
      variantId: parsed.data.variantId,
      phone,
    };
    const existing = await prisma.backInStockSignup.findFirst({ where });
    if (existing) return { ok: true, signup: backInStockToPublic(rowToSignup(existing)), duplicate: true };
    try {
      // Language wave L1 (audit 03 F7): persist the browsing locale
      // the route resolved for this signup (the `locale` parameter,
      // previously used only for error copy) so the notify send path
      // can render in it. A duplicate keeps the FIRST signup's
      // locale — the row above is returned untouched.
      const created = await prisma.backInStockSignup.create({ data: { ...where, locale } });
      return { ok: true, signup: backInStockToPublic(rowToSignup(created)), duplicate: false };
    } catch (e) {
      if (typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002") {
        const winner = await prisma.backInStockSignup.findFirst({ where });
        if (winner) return { ok: true, signup: backInStockToPublic(rowToSignup(winner)), duplicate: true };
      }
      throw e;
    }
  }

  async listForProduct(productId: string): Promise<BackInStockSignupPublic[]> {
    const rows = await prisma.backInStockSignup.findMany({
      where: { productId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => backInStockToPublic(rowToSignup(r)));
  }

  /** Raw rows for the notify job — server-side only. */
  async pendingForVariant(productId: string, variantId: string | null): Promise<BackInStockSignup[]> {
    const rows = await prisma.backInStockSignup.findMany({
      where: { productId, variantId, notifiedAt: null },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(rowToSignup);
  }
}

/** Shared DB store used by the public signup route. */
export const dbBackInStockStore = new PrismaBackInStockStore();
