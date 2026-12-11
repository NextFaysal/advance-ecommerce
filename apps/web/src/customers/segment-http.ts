/**
 * Shared guard + serialization for the admin segment API routes
 * (app/api/v1/admin/customers/segments/*) — CRM W4.
 * Read = customers.view, write = customers.edit (same gates as the
 * customers list/profile APIs).
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { validateSessionToken, type SessionUser } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { validateRules, type SegmentRules } from "./segments";

export function segmentErr(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

export type SegmentAuth =
  | { ok: true; user: SessionUser }
  | { ok: false; response: NextResponse };

export async function requireSegmentPermission(
  permission: PermissionKey,
): Promise<SegmentAuth> {
  const token = cookies().get("admin_session")?.value;
  if (!token) {
    return { ok: false, response: segmentErr("UNAUTHENTICATED", "Admin login required.", 401) };
  }
  let session: Awaited<ReturnType<typeof validateSessionToken>> = null;
  try {
    session = await validateSessionToken(token);
  } catch {
    return {
      ok: false,
      response: segmentErr("DB_NOT_READY", "Session check needs a working database.", 503),
    };
  }
  if (!session) {
    return {
      ok: false,
      response: segmentErr("UNAUTHENTICATED", "Session expired or revoked.", 401),
    };
  }
  try {
    requirePermission(session.user.permissions, permission);
  } catch (e) {
    if (e instanceof RbacError) {
      return { ok: false, response: segmentErr("FORBIDDEN", e.message, 403) };
    }
    throw e;
  }
  return { ok: true, user: session.user };
}

export interface SegmentRowLike {
  id: string;
  name: string;
  description: string | null;
  rules: unknown;
  cachedCount: number | null;
  cachedAt: Date | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** API shape; stored rules are re-validated, invalid rows surface honestly. */
export function serializeSegment(row: SegmentRowLike, liveCount?: number) {
  const validated = validateRules(row.rules);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    rules: validated.ok ? validated.rules : null,
    rulesValid: validated.ok,
    cachedCount: row.cachedCount,
    cachedAt: row.cachedAt?.toISOString() ?? null,
    ...(liveCount !== undefined ? { liveCount } : {}),
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface SegmentWriteInput {
  name: string;
  description: string | null;
  rules: SegmentRules;
}

/** Parse a create/update body; returns errors instead of throwing. */
export function parseSegmentWriteBody(
  body: unknown,
): { ok: true; input: SegmentWriteInput } | { ok: false; errors: string[] } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, errors: ["body must be an object { name, description?, rules }"] };
  }
  const raw = body as Record<string, unknown>;
  const errors: string[] = [];
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (name === "" || name.length > 120) errors.push("name must be 1..120 characters");
  let description: string | null = null;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string" || raw.description.trim().length > 500) {
      errors.push("description must be a string ≤500 characters");
    } else {
      description = raw.description.trim() || null;
    }
  }
  const validated = validateRules(raw.rules);
  if (!validated.ok) errors.push(...validated.errors);
  if (errors.length > 0 || !validated.ok) return { ok: false, errors };
  return { ok: true, input: { name, description, rules: validated.rules } };
}
