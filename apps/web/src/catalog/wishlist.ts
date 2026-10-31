/**
 * Wishlist — local store + server sync (wishlist server-sync wave,
 * 2026-10-31; audit doc 36 item A1).
 *
 * History: until customer auth (Step 13) landed this was local-only
 * (localStorage) and owed a server table. That table now exists
 * (WishlistItem, migration 20261031120000_wishlist_items) with APIs at
 * /api/v1/public/account/wishlist, so the two stores work like this:
 *
 * - localStorage remains the guest/offline store and the synchronous
 *   read path for every consumer (toggle buttons, /wishlist, header
 *   counts) — the exported signatures below are unchanged.
 * - When a customer session exists, syncWishlistWithServer() runs the
 *   merge: the FIRST sync from a browser uploads its local ids to the
 *   server (bulk merge, de-duped server-side) and adopts the union;
 *   later syncs adopt the server list as the source of truth.
 * - While logged in, toggleWishlistId() also writes through to the API
 *   (fire-and-forget; a 401 flips the module back to guest mode, a
 *   network failure leaves the local state standing and the next sync
 *   reconciles — with one honest limit: a removal made while offline
 *   can be undone by the union merge if it was the browser's first
 *   sync, since a first sync cannot tell "removed" from "never had").
 * - Guests never call the write API successfully (401) and see no
 *   behaviour change.
 *
 * The wishlist works at product level: server rows created from here
 * always carry variantId = null.
 */

const STORAGE_KEY = "advance-ecommerce:wishlist";
const SYNCED_FLAG_KEY = "advance-ecommerce:wishlist-server-synced";
const API_URL = "/api/v1/public/account/wishlist";

/**
 * Same-tab change notification (the `storage` event never fires in the
 * tab that wrote). Mirrors the compare module's CHANGE_EVENT pattern:
 * the header badge and any mounted toggle buttons subscribe to this so
 * a toggle anywhere updates everywhere in the tab instantly.
 */
export const WISHLIST_CHANGE_EVENT = "advance-ecommerce:wishlist-changed";

export function getWishlistIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeLocalIds(ids: string[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  window.dispatchEvent(new Event(WISHLIST_CHANGE_EVENT));
}

export function toggleWishlistId(productId: string): string[] {
  const current = getWishlistIds();
  const next = current.includes(productId)
    ? current.filter((id) => id !== productId)
    : [...current, productId];
  if (typeof window !== "undefined") {
    writeLocalIds(next);
    // Write-through for logged-in customers; a no-op for guests.
    void pushWishlistChange(productId, next.includes(productId));
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Server sync                                                         */
/* ------------------------------------------------------------------ */

type SyncState = "unknown" | "guest" | "customer";
let syncState: SyncState = "unknown";
let inflightSync: Promise<string[]> | null = null;

interface WishlistApiPayload {
  data?: { productIds?: unknown };
}

function parseProductIds(payload: unknown): string[] | null {
  const ids = (payload as WishlistApiPayload | null)?.data?.productIds;
  if (!Array.isArray(ids)) return null;
  return ids.filter((x): x is string => typeof x === "string");
}

/** Fire-and-forget write-through behind toggleWishlistId(). */
async function pushWishlistChange(productId: string, added: boolean): Promise<void> {
  if (syncState === "guest") return;
  try {
    const res = await fetch(API_URL, added
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ productId }),
        }
      : {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ productId }),
        });
    if (res.status === 401) {
      syncState = "guest";
    } else if (res.ok) {
      syncState = "customer";
    }
  } catch {
    // Offline / network failure: local state stands; the next
    // syncWishlistWithServer() reconciles.
  }
}

/**
 * Reconcile the local list with the server list for the logged-in
 * customer and return the effective product ids (the local list,
 * unchanged, for guests). Safe to call on mount from any consumer —
 * concurrent calls share one in-flight request.
 */
export function syncWishlistWithServer(): Promise<string[]> {
  if (typeof window === "undefined") return Promise.resolve([]);
  if (inflightSync !== null) return inflightSync;
  inflightSync = runSync().finally(() => {
    inflightSync = null;
  });
  return inflightSync;
}

async function runSync(): Promise<string[]> {
  const localIds = getWishlistIds();
  let res: Response;
  try {
    res = await fetch(API_URL, { method: "GET" });
  } catch {
    return localIds; // Offline: local store is the truth for now.
  }
  if (res.status === 401) {
    syncState = "guest";
    return localIds;
  }
  if (!res.ok) return localIds;
  const serverIds = parseProductIds(await res.json().catch(() => null));
  if (serverIds === null) return localIds;
  syncState = "customer";

  let firstSync = false;
  try {
    firstSync = window.localStorage.getItem(SYNCED_FLAG_KEY) !== "1";
  } catch {
    firstSync = false;
  }

  if (!firstSync) {
    // This browser has merged before: the server list (kept current by
    // write-through) is the source of truth.
    if (serverIds.join("\x00") !== localIds.join("\x00")) writeLocalIds(serverIds);
    return serverIds;
  }

  // First sync from this browser: union — upload the local-only ids,
  // then adopt the server's authoritative list.
  const serverSet = new Set(serverIds);
  const localOnly = localIds.filter((id) => !serverSet.has(id));
  let effective = [...new Set([...serverIds, ...localIds])];
  if (localOnly.length > 0) {
    try {
      const postRes = await fetch(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productIds: localOnly }),
      });
      if (postRes.ok) {
        const merged = parseProductIds(await postRes.json().catch(() => null));
        if (merged !== null) effective = merged;
      }
    } catch {
      // Keep the local union; the upload retries on the next sync
      // (the synced flag is only set after this point on success).
      return effective;
    }
  }
  try {
    window.localStorage.setItem(SYNCED_FLAG_KEY, "1");
  } catch {
    // Storage unavailable: the next load simply merges again (the
    // merge is idempotent, so this costs one extra request).
  }
  if (effective.join("\x00") !== localIds.join("\x00")) writeLocalIds(effective);
  return effective;
}
