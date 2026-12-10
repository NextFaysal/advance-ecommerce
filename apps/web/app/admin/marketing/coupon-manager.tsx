"use client";

// Coupon manager — real DB-backed admin UI (2026-10-25).
// The list arrives from the server page (listCouponsDb) and toggles go
// through PATCH /api/v1/admin/coupons/[id]; the API's answer is shown
// as-is — this component never claims success on its own. When the
// server page could not read the database it passes dbReady=false and
// an honest unavailable state renders instead of any rows.
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/table";
import { Money, formatPoisha } from "@/components/ui/money";
import type { CouponRecord } from "@/marketing/service";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MARKETING_STRINGS, type MarketingStrings } from "./strings";
import { apiErrorText } from "@/admin/api-error";

function typeLabels(s: MarketingStrings): Record<CouponRecord["type"], string> {
  return {
    percent: s.couponTypePercent,
    fixed: s.couponTypeFixed,
    free_shipping: s.couponTypeFreeShipping,
    first_order: s.couponTypeFirstOrder,
  };
}

function couponDiscountLabel(c: CouponRecord, s: MarketingStrings): string {
  if (c.type === "percent") {
    const cap =
      c.maxDiscountPoisha !== null ? interpolate(s.couponMaxSuffix, { cap: formatPoisha(c.maxDiscountPoisha) }) : "";
    return `${c.valuePercent ?? 0}%${cap}`;
  }
  if (c.type === "fixed") return formatPoisha(c.valuePoisha ?? 0);
  if (c.type === "free_shipping") return s.couponFreeDelivery;
  return s.couponFirstOrderSpecial;
}

export default function CouponManager({
  initialCoupons,
  dbReady,
}: {
  initialCoupons: CouponRecord[];
  dbReady: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MARKETING_STRINGS);
  const [coupons, setCoupons] = useState<CouponRecord[]>(initialCoupons);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The server page re-reads the DB after a router.refresh() (e.g. the
  // create form below succeeded) — adopt the fresh list when it changes.
  useEffect(() => {
    setCoupons(initialCoupons);
  }, [initialCoupons]);

  async function toggle(coupon: CouponRecord) {
    setBusyId(coupon.id);
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/coupons/${coupon.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !coupon.isActive }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        data?: { coupon?: CouponRecord };
        error?: { message?: string };
      };
      if (!res.ok || !data.data?.coupon) {
        setError(apiErrorText(data.error, locale, interpolate(s.couponFailedState, { status: res.status })));
        return;
      }
      const updated = data.data.coupon;
      setCoupons((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    } catch {
      setError(s.couponNetworkState);
    } finally {
      setBusyId(null);
    }
  }

  if (!dbReady) {
    return (
      <Card>
        <h3 className="font-semibold text-text-main">{s.couponDbTitle}</h3>
        <p className="mt-1 text-sm text-text-muted">{s.couponDbText}</p>
      </Card>
    );
  }

  const rows = coupons.map((c) => ({
    code: <span className="font-mono font-semibold">{c.code}</span>,
    type: typeLabels(s)[c.type] ?? c.type,
    discount: <span className="tnum">{couponDiscountLabel(c, s)}</span>,
    minCart: c.minCartPoisha !== null ? <Money poisha={c.minCartPoisha} /> : s.noCondition,
    used: <span className="tnum">{c.usageLimit !== null ? `${c.usedCount} / ${c.usageLimit}` : `${c.usedCount}`}</span>,
    status: c.isActive ? (
      <Badge tone="success">{s.couponActive}</Badge>
    ) : (
      <Badge tone="neutral">{s.couponOff}</Badge>
    ),
    action: (
      <Button
        type="button"
        variant={c.isActive ? "secondary" : "primary"}
        disabled={busyId === c.id}
        onClick={() => toggle(c)}
      >
        {busyId === c.id ? s.couponBusy : c.isActive ? s.couponTurnOff : s.couponTurnOn}
      </Button>
    ),
  }));

  return (
    <div>
      <DataTable
        caption={s.couponCaption}
        columns={[
          { key: "code", header: s.couponColCode },
          { key: "type", header: s.couponColType },
          { key: "discount", header: s.couponColDiscount },
          { key: "minCart", header: s.couponColMinCart },
          { key: "used", header: s.couponColUsed },
          { key: "status", header: s.couponColStatus },
          { key: "action", header: s.couponColAction },
        ]}
        rows={rows}
      />
      {coupons.length === 0 ? (
        <p className="mt-3 text-sm text-text-muted">{s.couponEmpty}</p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
