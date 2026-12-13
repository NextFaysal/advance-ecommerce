"use client";

// EMI note for the checkout summary rail (ADV-18B; Real EMI W1+W2).
// LEGACY DISPLAY ONLY: when real EMI is offered (module.emi ON +
// merchant toggle ON) this renders NOTHING — the EmiCheckoutPanel in
// the payment step is the one real surface (bank/tenure choice,
// submitted with the order), and a second summary quote could only
// disagree with it. While module.emi is off, the legacy display
// breakdowns render exactly as before. Renders nothing when EMI is
// off or the subtotal is below the minimum.
import { useEffect, useState } from "react";
import { formatPoisha } from "@/components/ui/money";

interface EmiLineWire {
  months: number;
  perMonthPoisha: number;
  totalPoisha: number;
}

interface EmiConfigWire {
  data?: {
    config?: { labelBn?: string };
    breakdowns?: Array<{
      months: number;
      totalWithSurchargePoisha: number;
      perMonthPoisha: number;
    }>;
    emi?: {
      config?: { enabled?: boolean };
    };
  };
}

export function EmiCheckoutNote({ subtotalPoisha }: { subtotalPoisha: number }) {
  const [state, setState] = useState<{ label: string; lines: EmiLineWire[] } | null>(null);

  useEffect(() => {
    if (subtotalPoisha <= 0) return;
    let cancelled = false;
    void fetch(`/api/v1/public/marketing/emi-config?total=${subtotalPoisha}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (cancelled || json === null) return;
        const data = (json as EmiConfigWire).data;
        const label = data?.config?.labelBn ?? "EMI সুবিধা ব্যাংক কার্ডে — চূড়ান্ত শর্ত ব্যাংকের";
        // Real EMI offered -> the checkout panel owns the surface.
        if (data?.emi?.config?.enabled === true) return;
        // Legacy fallback: the server suppresses breakdowns once
        // module.emi is activated, so these only exist pre-real-EMI.
        if (data?.breakdowns !== undefined && data.breakdowns.length > 0) {
          setState({
            label,
            lines: data.breakdowns.map((b) => ({
              months: b.months,
              perMonthPoisha: b.perMonthPoisha,
              totalPoisha: b.totalWithSurchargePoisha,
            })),
          });
        }
      })
      .catch(() => {
        // display-only garnish — failure just hides the note
      });
    return () => {
      cancelled = true;
    };
  }, [subtotalPoisha]);

  if (state === null) return null;
  return (
    <div className="mt-3 rounded-xl bg-surface-2 p-3 text-xs text-text-muted ring-1 ring-border">
      <p className="font-bold text-text-main">{state.label}</p>
      <ul className="mt-1 space-y-0.5">
        {state.lines.map((b) => (
          <li key={b.months}>
            {b.months} মাসে মাসে {formatPoisha(b.perMonthPoisha)} (মোট {formatPoisha(b.totalPoisha)})
          </li>
        ))}
      </ul>
      <p className="mt-1 text-text-subtle">চেকআউটে পুরো টাকাই আপনার পছন্দের পেমেন্ট মাধ্যমে নেওয়া হবে — EMI ব্যাংক কার্ডে প্রযোজ্য।</p>
    </div>
  );
}
