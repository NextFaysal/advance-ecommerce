/**
 * Feature-flag store — Agent 16 (B2B), migrated to the unified reader
 * by Agent 62.
 *
 * This file previously kept its own in-memory demo store. It is now a
 * thin adapter over the ONE unified flag store in src/lib/feature-flags.ts
 * — the same store the feature-flags API PATCHes — so a toggle in
 * Admin > Settings > Feature Flags is visible to the B2B routes and
 * page in the same process. The exported API is unchanged (B2bFlagStore,
 * InMemoryB2bFlagStore, demoB2bFlags, isB2bEnabled), so consumers —
 * src/b2b/guard.ts, the B2B page — keep working untouched; the class
 * now delegates to the shared unified store instead of holding private
 * state.
 *
 * The real flag lives in the DB `feature_flags` table as `module.b2b`
 * (paid v2 add-on, OFF by default; it IS in the seed FEATURE_FLAGS
 * catalogue and in the unified reader's definitions). A locked module
 * returns 403 FEATURE_LOCKED. When the DB-backed source replaces the
 * demo source inside src/lib/feature-flags.ts, this file needs no
 * change.
 */
import { featureFlags } from "../lib/feature-flags";

export type B2bFlagKey = "module.b2b" | "module.b2b_portal";

export interface B2bFlagStore {
  isEnabled(key: B2bFlagKey): boolean;
  list(): Record<B2bFlagKey, boolean>;
}

/* ------------------------------------------------------------------ */
/* Split-flag trap (W8 hardening, audit Medium #10)                    */
/*                                                                     */
/* Two flags gate one trading relationship: module.b2b (staff admin)  */
/* and module.b2b_portal (buyer portal). Both seed OFF and activation */
/* is Developer-only, so unifying them would silently change what a   */
/* Developer activated on existing installs. Instead the mismatch     */
/* states are made loud and non-lossy:                                */
/*  - portal ON + admin OFF: buyer TRADING surfaces (price list, RFQ, */
/*    bulk, accept) refuse with an honest bn+en message — no RFQ is   */
/*    accepted into a queue staff cannot open. Read-only account      */
/*    surfaces (dashboard status, own quotations/orders) stay up.     */
/*  - admin ON + portal OFF: staff can fully configure (incl. group   */
/*    pricing — its API no longer requires the portal flag), and the  */
/*    admin page warns buyers cannot see/use the portal yet.          */
/* Dynamic sidebar behaviour is untouched: OFF still hides nav.       */
/* ------------------------------------------------------------------ */

export type B2bFlagMismatch = "portal-without-admin" | "admin-without-portal" | null;

export function b2bFlagMismatch(adminOn: boolean, portalOn: boolean): B2bFlagMismatch {
  if (portalOn && !adminOn) return "portal-without-admin";
  if (adminOn && !portalOn) return "admin-without-portal";
  return null;
}

export interface B2bTradingRefusal {
  status: number;
  code: string;
  message: string;
}

/**
 * Pure trading gate shared by the portal guard (price list / RFQ /
 * bulk / accept). Returns null when trading may proceed. Order:
 * admin-module mismatch first (store-side misconfiguration), then
 * buyer approval (W8, audit Medium #12: PENDING / SUSPENDED /
 * REJECTED buyers must not see group prices or submit — previously
 * only conversion blocked them, after staff had priced their RFQ).
 */
export function b2bTradingRefusal(input: {
  adminOn: boolean;
  approvalStatus: string;
}): B2bTradingRefusal | null {
  if (!input.adminOn) {
    return {
      status: 403,
      code: "B2B_TRADING_UNAVAILABLE",
      message:
        "পাইকারি অর্ডার এখন সাময়িকভাবে বন্ধ আছে — অনুগ্রহ করে স্টোরে যোগাযোগ করুন। আপনার অনুরোধটি গ্রহণ করা হয়নি। / Wholesale ordering is temporarily unavailable — please contact the store. Your request was not accepted.",
    };
  }
  if (input.approvalStatus !== "APPROVED") {
    const statusBn =
      input.approvalStatus === "PENDING"
        ? "অনুমোদনের অপেক্ষায় আছে"
        : input.approvalStatus === "SUSPENDED"
          ? "স্থগিত আছে"
          : "অনুমোদিত নয়";
    return {
      status: 403,
      code: "B2B_ACCOUNT_NOT_APPROVED",
      message: `আপনার B2B অ্যাকাউন্ট ${statusBn} (${input.approvalStatus}) — অনুমোদিত না হওয়া পর্যন্ত পাইকারি মূল্য দেখা বা RFQ/বাল্ক অর্ডার পাঠানো যাবে না। স্টোরে যোগাযোগ করুন। / Your B2B account is ${input.approvalStatus} — wholesale prices and RFQ/bulk submission unlock once the store approves it. Please contact the store.`,
    };
  }
  return null;
}

/** RFQ + bulk submissions per buyer profile per window (W8). One
 *  bulk CSV can carry 500 rows, so 10/hour is generous for a real
 *  buyer and still stops meta-doc / staff-queue flooding. Keyed by
 *  profile, not IP: BD buyers share carrier NATs and IPs are
 *  spoofable via x-forwarded-for. */
export const B2B_SUBMIT_RATE_MAX = 10;
export const B2B_SUBMIT_RATE_WINDOW_MS = 3_600_000;

/**
 * Adapter over the unified flag store (src/lib/feature-flags.ts).
 * READ-ONLY (hardening, 2026-12-06): the public setter was removed —
 * it had zero callers, and the ONLY write path to flag state is the
 * developer-gated feature-flags API (`feature_flags.activate`).
 */
export class InMemoryB2bFlagStore implements B2bFlagStore {
  isEnabled(key: B2bFlagKey): boolean { return featureFlags.isFeatureEnabled(key); }
  list(): Record<B2bFlagKey, boolean> {
    return {
      "module.b2b": featureFlags.isFeatureEnabled("module.b2b"),
      "module.b2b_portal": featureFlags.isFeatureEnabled("module.b2b_portal"),
    };
  }
}

export const demoB2bFlags: B2bFlagStore = new InMemoryB2bFlagStore();
export function isB2bEnabled(store: B2bFlagStore = demoB2bFlags): boolean {
  return store.isEnabled("module.b2b");
}
