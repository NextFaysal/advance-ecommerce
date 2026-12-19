"use client";

/**
 * Public shipping rates for cart surfaces — the SAME settings the
 * checkout/order pipeline charges from (shipping.*_poisha, served
 * allowlisted by GET /api/v1/public/settings). Cart drawer + cart
 * page read this so a free-delivery claim can never disagree with
 * the charge at checkout: freeAbovePoisha ≤ 0 = no free delivery,
 * and surfaces must not claim it. Falls back to the built-in
 * defaults (inside ৳60 / outside ৳120 / free-above off) until the
 * fetch lands or if it fails — the same defaults settings.ts ships.
 */
import { useEffect, useState } from "react";

export interface PublicShippingRates {
  insideDhakaPoisha: number;
  outsideDhakaPoisha: number;
  freeAbovePoisha: number;
}

export const DEFAULT_PUBLIC_SHIPPING: PublicShippingRates = {
  insideDhakaPoisha: 6000,
  outsideDhakaPoisha: 12000,
  freeAbovePoisha: 0,
};

let cached: Promise<PublicShippingRates> | null = null;

function parsePoisha(raw: unknown, fallback: number): number {
  const n = typeof raw === "string" ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadPublicShipping(): Promise<PublicShippingRates> {
  cached ??= fetch("/api/v1/public/settings")
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => {
      const settings = (json as { data?: { settings?: Record<string, string> } } | null)
        ?.data?.settings;
      if (!settings) return DEFAULT_PUBLIC_SHIPPING;
      return {
        insideDhakaPoisha: parsePoisha(
          settings["shipping.inside_dhaka_poisha"],
          DEFAULT_PUBLIC_SHIPPING.insideDhakaPoisha,
        ),
        outsideDhakaPoisha: parsePoisha(
          settings["shipping.outside_dhaka_poisha"],
          DEFAULT_PUBLIC_SHIPPING.outsideDhakaPoisha,
        ),
        freeAbovePoisha: parsePoisha(settings["shipping.free_above_poisha"], 0),
      };
    })
    .catch(() => DEFAULT_PUBLIC_SHIPPING);
  return cached;
}

export function usePublicShipping(): PublicShippingRates {
  const [rates, setRates] = useState<PublicShippingRates>(DEFAULT_PUBLIC_SHIPPING);
  useEffect(() => {
    let cancelled = false;
    void loadPublicShipping().then((r) => {
      if (!cancelled) setRates(r);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return rates;
}
