import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { z } from "zod";
import { guardError, requireAdmin } from "@/reports/guard";
import { maskPhone } from "@/checkout/validation";
import { demoResellerFlags, isResellerEnabled } from "@/reseller/flags";
import { isValidPortalPin } from "@/reseller/portal-auth";
import { getReseller, setResellerPortalPinDb } from "@/reseller/store";
import { recordDemoAudit } from "../../audit-log/store";

// Reseller portal PIN — set/reset (audit wave F1b, 2026-12-07).
// POST (resellers.manage): stores ONLY the scrypt hash of the new
// PIN on the Reseller row (portalPinHash). The PIN is the portal
// login credential — deliberately separate from the PUBLIC ?ref=
// attribution code, which no longer authenticates anyone. The
// plaintext PIN is never returned, never logged, and never written
// to the audit record (the audit carries only whether a PIN was
// already set). The admin communicates the PIN to the reseller
// out-of-band. Resellers with no PIN set cannot log in (fail
// closed) — the admin list surfaces that state per reseller.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "Reseller module is locked for this install (module.reseller is OFF)." } },
    { status: 403 },
  );
}

function dbNotReady() {
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "Reseller database is not available." } },
    { status: 503 },
  );
}

const bodySchema = z.object({
  resellerId: z.string().min(1),
  pin: z.string(),
});

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("resellers.manage");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isResellerEnabled(demoResellerFlags)) return locked();
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "resellerId + pin required.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  if (!isValidPortalPin(parsed.data.pin)) {
    return NextResponse.json(
      { error: { code: "INVALID_PIN", message: "PIN must be 4–8 digits." } },
      { status: 400 },
    );
  }
  try {
    const result = await setResellerPortalPinDb(parsed.data.resellerId, parsed.data.pin);
    if (!result.ok) {
      if (result.notFound) {
        return NextResponse.json({ error: { code: "NOT_FOUND", message: "Reseller not found." } }, { status: 404 });
      }
      return NextResponse.json({ error: { code: "PIN_SET_REJECTED", message: result.error } }, { status: 422 });
    }
    const reseller = await getReseller(parsed.data.resellerId);
    await recordDemoAudit({
      actorId: guard.userId,
      action: "resellers.portal_pin.set",
      entityType: "Reseller",
      entityId: parsed.data.resellerId,
      beforeJson: { portalPinSet: result.wasSet },
      afterJson: { portalPinSet: true },
      reason: result.wasSet
        ? "Reseller portal PIN reset from the admin panel."
        : "Reseller portal PIN set from the admin panel (first set).",
      ip: req.headers.get("x-forwarded-for"),
      userAgent: req.headers.get("user-agent"),
    });
    return NextResponse.json({
      data: {
        resellerId: parsed.data.resellerId,
        phoneMasked: reseller ? maskPhone(reseller.phone) : null,
        portalPinSet: true,
        wasSet: result.wasSet,
      },
      meta: {
        persistence: "database",
        note: "Only the PIN hash is stored; the PIN itself is not shown again. Tell the reseller the PIN out-of-band. Existing portal sessions stay valid until expiry — use the revoke-all action if a reset must kill them now.",
      },
    });
  } catch {
    return dbNotReady();
  }
}
