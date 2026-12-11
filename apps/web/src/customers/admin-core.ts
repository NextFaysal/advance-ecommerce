/**
 * CRM programme W2 (2026-12-11) — shared core for the admin customer
 * surfaces: the ONE filter builder behind list + export (so an export
 * always matches the list the staff member was looking at), and small
 * validation helpers (tags, birthDate, placeholder phones). The
 * session/permission guard lives in ./admin-guard (next/headers) so
 * this module stays importable from the orders repository.
 *
 * Phone masking stays at the data layer: routes pass every phone
 * through phoneForViewer() before it leaves the server.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";

export function requestMeta(req: Request): { ip?: string; userAgent?: string } {
  return {
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  };
}

/** Social sign-in placeholder phones (`g:<sub>` / `fb:<id>`) — no
 *  dialable number yet; attaching a real phone is the normal path. */
export function isPlaceholderPhone(phone: string): boolean {
  return phone.startsWith("g:") || phone.startsWith("fb:");
}

/** Trim, drop empties, dedupe (case-insensitive), cap length/count. */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw.trim().slice(0, 40);
    if (tag === "") continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 30) break;
  }
  return out;
}

/**
 * Parse a YYYY-MM-DD birthDate (UTC midnight, date-only semantics —
 * the account /me precedent). Returns { date } (null = clear),
 * or { error } for rollovers / future / pre-1900 values.
 */
export function parseBirthDate(
  value: string | null,
): { date: Date | null } | { error: string } {
  if (value === null) return { date: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return { error: "birthDate must be YYYY-MM-DD." };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const candidate = new Date(Date.UTC(y, mo - 1, d));
  if (
    candidate.getUTCFullYear() !== y ||
    candidate.getUTCMonth() !== mo - 1 ||
    candidate.getUTCDate() !== d ||
    candidate.getTime() > Date.now() ||
    y < 1900
  ) {
    return { error: "birthDate is not a valid past date." };
  }
  return { date: candidate };
}

export interface CustomerFilters {
  search?: string;
  tag?: string;
  blocked?: boolean;
  hasOrders?: boolean;
  createdFrom?: string; // YYYY-MM-DD (Asia/Dhaka day start applied as UTC date)
  createdTo?: string; // YYYY-MM-DD inclusive
  minSpendPoisha?: number; // delivered-order LTV floor, integer poisha
  district?: string;
}

/**
 * Build the Prisma `where` for list + export. minSpendPoisha and
 * district need id pre-queries (LTV is an Order aggregate; district
 * lives on Address/Order, not Customer) — resolved here so both
 * surfaces share the exact semantics. Returns a plain record the
 * caller casts, matching the repository's existing style.
 */
export async function customerWhere(
  filters: CustomerFilters,
): Promise<Record<string, unknown>> {
  const where: Record<string, unknown> = { deletedAt: null };
  const and: Record<string, unknown>[] = [];

  if (filters.tag) where.tags = { has: filters.tag };
  if (filters.blocked !== undefined) where.blocked = filters.blocked;
  if (filters.hasOrders !== undefined) {
    where.orders = filters.hasOrders ? { some: { deletedAt: null } } : { none: { deletedAt: null } };
  }
  if (filters.createdFrom || filters.createdTo) {
    const range: Record<string, Date> = {};
    if (filters.createdFrom) range.gte = new Date(`${filters.createdFrom}T00:00:00.000Z`);
    if (filters.createdTo) {
      const end = new Date(`${filters.createdTo}T00:00:00.000Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      range.lt = end;
    }
    where.createdAt = range;
  }
  if (filters.search && filters.search.trim() !== "") {
    const q = filters.search.trim();
    const or: Record<string, unknown>[] = [
      { name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { phone: { contains: q } },
      { tags: { has: q } },
    ];
    // A typed local number (017…) must find the stored +88017… row.
    const normalized = normalizeBdPhone(q);
    if (normalized) or.push({ phone: normalized });
    const digits = q.replace(/\D/g, "");
    if (digits.length >= 6) or.push({ phone: { contains: digits.slice(-10) } });
    and.push({ OR: or });
  }
  if (filters.district && filters.district.trim() !== "") {
    const district = filters.district.trim();
    and.push({
      OR: [
        { addresses: { some: { district: { contains: district, mode: "insensitive" } } } },
        { orders: { some: { district: { contains: district, mode: "insensitive" }, deletedAt: null } } },
      ],
    });
  }
  if (filters.minSpendPoisha !== undefined && filters.minSpendPoisha > 0) {
    const groups = await prisma.order.groupBy({
      by: ["customerId"],
      where: { status: "DELIVERED", deletedAt: null },
      _sum: { totalPoisha: true },
      having: { totalPoisha: { _sum: { gte: filters.minSpendPoisha } } },
    });
    and.push({ id: { in: groups.map((g) => g.customerId) } });
  }
  if (and.length > 0) where.AND = and;
  return where;
}

/** Query-string → CustomerFilters (shared by list + export routes). */
export function filtersFromSearchParams(params: URLSearchParams): CustomerFilters {
  const num = (key: string) => {
    const raw = params.get(key);
    if (raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const bool = (key: string) => {
    const raw = params.get(key);
    return raw === "true" ? true : raw === "false" ? false : undefined;
  };
  const str = (key: string) => {
    const raw = params.get(key)?.trim();
    return raw ? raw : undefined;
  };
  const date = (key: string) => {
    const raw = str(key);
    return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
  };
  const minSpend = num("minSpendPoisha");
  return {
    search: str("search"),
    tag: str("tag"),
    blocked: bool("blocked"),
    hasOrders: bool("hasOrders"),
    createdFrom: date("createdFrom"),
    createdTo: date("createdTo"),
    minSpendPoisha:
      minSpend !== undefined && minSpend > 0 ? Math.floor(minSpend) : undefined,
    district: str("district"),
  };
}
