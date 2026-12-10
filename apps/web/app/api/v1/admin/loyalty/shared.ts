/**
 * Shared helpers for loyalty / referral / affiliate admin APIs.
 * Permission constants live in app/admin/loyalty/server-data.ts
 * (LOYALTY_READ_PERMISSION = loyalty.view /
 * LOYALTY_MANAGE_PERMISSION = loyalty.manage).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAudit } from "@/lib/audit";

export function jsonError(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json(
    { error: { code, message, ...(details !== undefined ? { details } : {}) } },
    { status },
  );
}

export function featureLocked(action: string) {
  return jsonError(
    403,
    "FEATURE_LOCKED",
    `module.loyalty is OFF — ${action} creates new liability and is blocked. Reads, reversals, voids and payout decisions on existing liability remain available.`,
  );
}

export function dbNotReady() {
  return jsonError(503, "DB_NOT_READY", "Loyalty database is not available.");
}

export function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

/**
 * Audit one admin money action. Returns whether the row landed —
 * callers surface `auditRecorded` honestly instead of failing the
 * already-committed mutation. NEVER pass PINs or secrets; note the
 * audit sanitizer redacts any key containing "code", so partner
 * codes are recorded under `partnerRef`.
 */
export async function auditLoyalty(input: {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason: string;
  req: Request;
}): Promise<boolean> {
  const id = await writeAudit({
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    beforeJson: input.before ?? null,
    afterJson: input.after ?? null,
    reason: input.reason,
    ip: input.req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: input.req.headers.get("user-agent") ?? undefined,
  });
  return id !== null;
}

/** Affiliate attribution code (stored uppercase, unique). */
export const affiliateCodeSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{2,31}$/, "code must be 3-32 chars: A-Z, 0-9, - or _"));

export const affiliateSlugSchema = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{2,47}$/, "slug must be 3-48 chars: a-z, 0-9 or -"));

