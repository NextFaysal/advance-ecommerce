"use client";

/**
 * usePublicIdentity — the merchant's public identity for client
 * islands that cannot receive it as server props (shop document
 * title, BD-tools sender fields). Reads GET /api/v1/public/settings
 * (the same payload the storefront shell renders from) through one
 * shared module-level promise, so a page pays for at most one
 * request however many islands ask.
 *
 * Fail-soft: until the fetch resolves — and forever if it fails —
 * every field is "" ("not configured"), and consumers resolve the
 * neutral fallback through displayStoreName. Identity data must
 * never block or break the surface asking for it.
 */
import { useEffect, useState } from "react";

export interface PublicIdentity {
  storeName: string;
  logoUrl: string;
  supportPhone: string;
  storeAddress: string;
}

export const EMPTY_PUBLIC_IDENTITY: PublicIdentity = {
  storeName: "",
  logoUrl: "",
  supportPhone: "",
  storeAddress: "",
};

let sharedPromise: Promise<PublicIdentity> | null = null;

function fetchPublicIdentity(): Promise<PublicIdentity> {
  if (!sharedPromise) {
    sharedPromise = fetch("/api/v1/public/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: Partial<PublicIdentity> } | null) => {
        const data = json?.data ?? {};
        return {
          storeName: typeof data.storeName === "string" ? data.storeName : "",
          logoUrl: typeof data.logoUrl === "string" ? data.logoUrl : "",
          supportPhone:
            typeof data.supportPhone === "string" ? data.supportPhone : "",
          storeAddress:
            typeof data.storeAddress === "string" ? data.storeAddress : "",
        };
      })
      .catch(() => EMPTY_PUBLIC_IDENTITY);
  }
  return sharedPromise;
}

export function usePublicIdentity(): PublicIdentity {
  const [identity, setIdentity] = useState<PublicIdentity>(EMPTY_PUBLIC_IDENTITY);
  useEffect(() => {
    let live = true;
    void fetchPublicIdentity().then((value) => {
      if (live) setIdentity(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return identity;
}
