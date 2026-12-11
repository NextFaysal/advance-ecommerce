/**
 * Account polish read models — CRM W7 (audit Low list).
 *
 *  - Login-methods honesty: Google/Facebook show as linked ONLY
 *    when Customer.googleId / facebookId is actually bound (the old
 *    card inferred "Google sign-in" from a mere email address).
 *  - Sessions/devices: CustomerSession rows (userAgent/ip/
 *    deviceName/lastUsedAt/revokedAt) listed for the owner, with
 *    revoke-others. The current session is identified by token
 *    hash — the raw token never leaves the cookie.
 *  - My reviews: the customer's own Review rows with product title
 *    + moderation status.
 *
 * Kept out of src/customer-auth/auth.ts (W6 touches the social
 * registration seam there concurrently).
 */
import { createHash } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";

/** Same SHA-256 token hash as src/customer-auth/auth.ts
 *  hashCustomerSessionToken — recomputed here so this module does
 *  not pull the Next-runtime auth module (React cache) into
 *  non-Next callers. */
function hashCustomerSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface LinkedLoginMethods {
  googleLinked: boolean;
  facebookLinked: boolean;
}

export async function getLinkedLoginMethods(
  customerId: string,
): Promise<LinkedLoginMethods> {
  const row = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { googleId: true, facebookId: true },
  });
  return {
    googleLinked: row?.googleId != null,
    facebookLinked: row?.facebookId != null,
  };
}

export interface AccountSessionView {
  id: string;
  deviceName: string | null;
  userAgent: string | null;
  ip: string | null;
  lastUsedAt: string;
  createdAt: string;
  expiresAt: string;
  /** True for the session making this request. */
  current: boolean;
}

/** Active (unrevoked, unexpired) sessions, most recent first. */
export async function listAccountSessions(
  customerId: string,
  currentToken: string | null,
): Promise<AccountSessionView[]> {
  const currentHash = currentToken ? hashCustomerSessionToken(currentToken) : null;
  const rows = await prisma.customerSession.findMany({
    where: { customerId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: "desc" },
    take: 50,
  });
  return rows.map((r) => ({
    id: r.id,
    deviceName: r.deviceName,
    userAgent: r.userAgent,
    ip: r.ip,
    lastUsedAt: r.lastUsedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    current: currentHash !== null && r.tokenHash === currentHash,
  }));
}

/**
 * Revoke every OTHER active session (the current one stays).
 * Returns how many were revoked.
 */
export async function revokeOtherAccountSessions(
  customerId: string,
  currentToken: string,
): Promise<number> {
  const result = await prisma.customerSession.updateMany({
    where: {
      customerId,
      revokedAt: null,
      tokenHash: { not: hashCustomerSessionToken(currentToken) },
    },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export interface AccountReviewView {
  id: string;
  productId: string;
  productTitleBn: string;
  productTitleEn: string;
  productSlug: string;
  rating: number;
  title: string | null;
  body: string;
  status: string;
  createdAt: string;
}

export async function listAccountReviews(
  customerId: string,
  limit = 50,
): Promise<AccountReviewView[]> {
  const rows = await prisma.review.findMany({
    where: { customerId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
    include: { product: { select: { titleBn: true, titleEn: true, slug: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    productId: r.productId,
    productTitleBn: r.product.titleBn,
    productTitleEn: r.product.titleEn,
    productSlug: r.product.slug,
    rating: r.rating,
    title: r.title,
    body: r.body,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}
