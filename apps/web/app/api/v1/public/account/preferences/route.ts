/**
 * GET /api/v1/public/account/preferences — the logged-in customer's
 *     saved account preferences (language / store theme / numerals),
 *     persisted in the Setting doc `customers.prefs.<customerId>`
 *     (src/customer-auth/preferences.ts — a Setting document, not a
 *     Customer column; the schema has no preferences field).
 * PUT /api/v1/public/account/preferences — replace the saved
 *     preferences (whole-doc, last write wins; the server stamps
 *     updatedAt). Body: { locale: "bn"|"en"|null,
 *     themeId: string|null, numerals: "latn"|"bn"|null }.
 *
 * Guests (no customer session / API token) get 401 on both methods —
 * guest choices stay in localStorage/cookies and are never written
 * here under a fake identity. The client sync lives in
 * src/customer-auth/preference-sync.tsx: server wins on load/login,
 * local changes write through.
 */
import { NextResponse } from "next/server";
import { errorResponse, requireCustomer, unauthorized } from "@/customer-auth/http";
import { loadCustomerPreferences, parseCustomerPreferencesBody, saveCustomerPreferences } from "@/customer-auth/preferences";

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const prefs = await loadCustomerPreferences(customer.id);
  return NextResponse.json({
    data: prefs,
    meta: { persistence: "setting-doc", docKey: `customers.prefs.${customer.id}` },
  });
}

export async function PUT(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const body = await req.json().catch(() => null);
  const parsed = parseCustomerPreferencesBody(body);
  if (parsed === null) {
    return errorResponse("VALIDATION_ERROR", "পছন্দগুলো সঠিক নয় — locale/themeId/numerals যাচাই করুন।", 400);
  }
  try {
    const saved = await saveCustomerPreferences(customer.id, parsed);
    return NextResponse.json({ data: saved, meta: { persistence: "setting-doc" } });
  } catch {
    return errorResponse("PERSISTENCE_FAILED", "পছন্দগুলো সেভ করা যায়নি — আবার চেষ্টা করুন।", 503);
  }
}
