"use client";

/**
 * Real EMI — client-side config access (W2, 2026-12-13).
 *
 * The public endpoint (GET /api/v1/public/marketing/emi-config)
 * publishes the customer-facing projection of the merchant config:
 * enabled banks only, and rateBps already zeroed where the bank or
 * merchant bears the interest (the merchant's absorbed rate is never
 * published — see toPublicEmiConfigV2 in the engine). That
 * projection is enough to reconstruct an EmiConfig the PURE engine
 * (src/payments/emi/engine, client-safe by design) can price with:
 * every customer-facing figure — monthly, total payable, customer
 * interest — comes out identical to the server's, because the only
 * numbers withheld are ones the customer never pays.
 *
 * Figures are still ESTIMATES: SSLCommerz/bank terms on the hosted
 * gateway page are authoritative, and the UI copy says so. The
 * server re-validates any submitted {bankId, months} selection
 * against the real config at order creation (W3).
 *
 * Failure mode is always "no EMI shown": a failed fetch, module off,
 * or merchant toggle off all resolve to null and every surface
 * renders nothing — never a guessed plan.
 */
import { useEffect, useState } from "react";
import type { EmiConfig, PublicEmiConfigV2 } from "@/payments/emi/engine";

interface EmiConfigWire {
  data?: { emi?: { config?: PublicEmiConfigV2 } };
  meta?: { emiModule?: string };
}

/** Public projection -> engine config. Banks in the projection are
 *  enabled by construction; tenures/overrides carry customer rates. */
export function publicToEmiConfig(pub: PublicEmiConfigV2): EmiConfig {
  return {
    version: 2,
    enabled: pub.enabled,
    gateway: pub.gateway,
    minOrderPoisha: pub.minOrderPoisha,
    banks: pub.banks.map((b) => ({ ...b, enabled: true })),
    tenures: pub.tenures.map((t) => ({ ...t })),
    bankOverrides: pub.bankOverrides.map((o) => ({ ...o })),
  };
}

let cached: Promise<EmiConfig | null> | null = null;

/**
 * Fetch the offered EMI config once per page session (checkout and
 * cart share it). Resolves null when EMI is not offered (module off,
 * merchant toggle off, no banks/tenures) or the fetch fails.
 */
export function fetchEmiConfig(): Promise<EmiConfig | null> {
  if (cached !== null) return cached;
  cached = fetch("/api/v1/public/marketing/emi-config")
    .then((res) => (res.ok ? res.json() : null))
    .then((json: unknown) => {
      const pub = (json as EmiConfigWire | null)?.data?.emi?.config;
      if (!pub || pub.enabled !== true) return null;
      if (pub.banks.length === 0 || pub.tenures.length === 0) return null;
      return publicToEmiConfig(pub);
    })
    .catch(() => null);
  return cached;
}

/** React hook: null while loading and whenever EMI is not offered. */
export function useEmiConfig(): EmiConfig | null {
  const [config, setConfig] = useState<EmiConfig | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchEmiConfig().then((c) => {
      if (!cancelled) setConfig(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return config;
}

/** The selection the checkout submits as `emi: { bankId, months }`
 *  alongside paymentMethod "sslcommerz" (W3 validates server-side). */
export interface EmiSelection {
  bankId: string;
  months: number;
}
