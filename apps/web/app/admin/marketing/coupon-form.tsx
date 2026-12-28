"use client";

// Coupon create form — marketing page.
// Posts to the coupons API: POST /api/v1/admin/coupons, which validates
// with the marketing coupon schema and persists to the Coupon table
// (src/marketing/repository). The result message is whatever the API
// returns — this form never claims success on its own; on success it
// refreshes the server page so the coupon list above re-reads the DB.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MARKETING_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

type CouponTypeChoice = "percent" | "fixed" | "free_shipping" | "first_order";

export interface CouponAffiliateOption {
  code: string;
  name: string;
  status: string;
}

export default function CouponForm({ affiliates = [] }: { affiliates?: CouponAffiliateOption[] }) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, MARKETING_STRINGS);
  const [code, setCode] = useState("");
  const [type, setType] = useState<CouponTypeChoice>("percent");
  const [value, setValue] = useState("10");
  const [minCart, setMinCart] = useState("");
  const [affiliateCode, setAffiliateCode] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setStatus(null);
    const numeric = Number.parseInt(value, 10);
    const body = {
      code: code.trim(),
      type,
      valuePercent: type === "percent" && Number.isFinite(numeric) ? numeric : null,
      valuePoisha: type !== "percent" && Number.isFinite(numeric) ? numeric * 100 : null,
      minCartPoisha: minCart === "" ? null : Number.parseInt(minCart, 10) * 100,
      maxDiscountPoisha: null,
      usageLimit: null,
      perUserLimit: null,
      startsAt: null,
      endsAt: null,
      stackable: false,
      isActive: true,
      // Phase 6 affiliate link: stored as the customerGroup marker
      // `affiliate:<CODE>` (schema-free; see src/loyalty/attribution.ts).
      // The admin API validates the partner exists. Empty = unlinked.
      customerGroup: affiliateCode.trim()
        ? `affiliate:${affiliateCode.trim().toUpperCase()}`
        : null,
    };
    try {
      const res = await fetch("/api/v1/admin/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        data?: { coupon?: { code?: string } };
        error?: { message?: string };
      };
      if (res.ok) {
        setStatus(interpolate(s.couponCreated, { code: data.data?.coupon?.code ?? body.code }));
        setCode("");
        setAffiliateCode("");
        router.refresh();
      } else {
        setStatus(apiErrorText(data.error, locale, interpolate(s.failedNothingSaved, { status: res.status })));
      }
    } catch {
      setStatus(s.networkNothingSaved);
    } finally {
      setSending(false);
    }
  }

  return (
    <Card>
      <h3 className="mb-1 font-semibold text-text-main">{s.couponFormTitle}</h3>
      <p className="mb-4 text-xs text-text-muted">{s.couponFormIntro}</p>
      <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          {s.couponCodeLabel}
          <input
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={s.couponCodePlaceholder}
            required
          />
        </label>
        <label className="text-sm">
          {s.couponTypeLabel}
          <select
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            value={type}
            onChange={(e) => setType(e.target.value as CouponTypeChoice)}
          >
            <option value="percent">{s.couponOptPercent}</option>
            <option value="fixed">{s.couponOptFixed}</option>
            <option value="free_shipping">{s.couponOptFreeShipping}</option>
            <option value="first_order">{s.couponOptFirstOrder}</option>
          </select>
        </label>
        <label className="text-sm">
          {type === "percent" ? s.couponValuePercent : s.couponValueAmount}
          <input
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            type="number"
            min={0}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <label className="text-sm">
          {s.couponMinCartLabel}
          <input
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            type="number"
            min={0}
            value={minCart}
            onChange={(e) => setMinCart(e.target.value)}
            placeholder={s.noCondition}
          />
        </label>
        <label className="text-sm sm:col-span-2">
          {s.couponAffiliatePick}
          <select
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            value={affiliates.some((a) => a.code === affiliateCode.trim().toUpperCase()) ? affiliateCode.trim().toUpperCase() : ""}
            onChange={(e) => setAffiliateCode(e.target.value)}
          >
            <option value="">{s.couponAffiliateNone}</option>
            {affiliates.map((a) => (
              <option key={a.code} value={a.code}>
                {a.name} ({a.code}){a.status !== "ACTIVE" ? ` · ${a.status}` : ""}
              </option>
            ))}
          </select>
          {affiliates.length === 0 ? (
            <span className="mt-1 block text-xs text-text-muted">{s.couponAffiliateEmpty}</span>
          ) : null}
        </label>
        <label className="text-sm sm:col-span-2">
          {s.couponAffiliateOrType} — {s.couponAffiliateLabel}
          <input
            className="mt-1 w-full min-h-[44px] rounded-xl border border-border bg-card px-3 py-2 text-text-main"
            value={affiliateCode}
            onChange={(e) => setAffiliateCode(e.target.value)}
            placeholder={s.couponAffiliatePlaceholder}
          />
          <span className="mt-1 block text-xs text-text-muted">{s.couponAffiliateNote}</span>
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" disabled={sending}>
            {sending ? s.couponSending : s.couponSubmit}
          </Button>
          {status ? (
            <p role="status" className="mt-2 text-sm text-text-muted">
              {status}
            </p>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
