"use client";

/**
 * Footer brand marks, honesty-filtered (live test 2026-12-19): the
 * footer used to advertise every payment/courier brand although
 * checkout offered COD only. These wrappers show only what is
 * actually enabled:
 *  - payments: GET /api/v1/public/payment-methods (the exact list
 *    checkout offers) + COD, which checkout always offers;
 *  - couriers: courier.<name>.enabled flags from the allowlisted
 *    public settings. No courier enabled → the row renders nothing.
 * While loading / on fetch failure: COD only, no couriers — never
 * claim a partner that may not be configured.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { Locale } from "@/i18n/locale";
import { CourierMarks, PaymentMarks, type MarkVariant } from "./brand-marks";

const COURIER_KEYS = ["pathao", "redx", "steadfast", "ecourier", "paperfly"] as const;

interface EnabledMarks {
  payments: string[];
  couriers: string[];
}

let cached: Promise<EnabledMarks> | null = null;

function loadEnabledMarks(): Promise<EnabledMarks> {
  cached ??= Promise.all([
    fetch("/api/v1/public/payment-methods")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const methods = (json as { data?: { methods?: { method: string }[] } } | null)
          ?.data?.methods;
        return Array.isArray(methods) ? methods.map((m) => m.method) : [];
      })
      .catch(() => [] as string[]),
    fetch("/api/v1/public/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const settings = (json as { data?: { settings?: Record<string, string> } } | null)
          ?.data?.settings;
        if (!settings) return [] as string[];
        return COURIER_KEYS.filter((k) => settings[`courier.${k}.enabled`] === "true");
      })
      .catch(() => [] as string[]),
  ]).then(([payments, couriers]) => ({ payments, couriers }));
  return cached;
}

function useEnabledMarks(): EnabledMarks {
  const [marks, setMarks] = useState<EnabledMarks>({ payments: [], couriers: [] });
  useEffect(() => {
    let cancelled = false;
    void loadEnabledMarks().then((m) => {
      if (!cancelled) setMarks(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return marks;
}

export function EnabledPaymentMarks({
  variant,
  className,
  locale,
}: {
  variant?: MarkVariant;
  className?: string;
  locale?: Locale;
}) {
  const { payments } = useEnabledMarks();
  return (
    <PaymentMarks
      variant={variant}
      className={className}
      locale={locale}
      only={[...payments, "cod"]}
    />
  );
}

export function EnabledCourierMarks({
  variant,
  className,
  locale,
  label,
}: {
  variant?: MarkVariant;
  className?: string;
  locale?: Locale;
  /** Optional row label rendered only when a courier is enabled. */
  label?: ReactNode;
}) {
  const { couriers } = useEnabledMarks();
  if (couriers.length === 0) return null;
  return (
    <>
      {label}
      <CourierMarks variant={variant} className={className} locale={locale} only={couriers} />
    </>
  );
}
