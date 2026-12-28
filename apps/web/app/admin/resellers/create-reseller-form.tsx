"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { RESELLERS_STRINGS } from "./strings";
import { Card } from "@/components/ui/card";
import { apiErrorText } from "@/admin/api-error";

// Create-reseller form (wave 7) — the write half of /admin/resellers.
// Posts to POST /api/v1/admin/resellers (the no-resellerId branch,
// resellers.manage + module.reseller gate server-side). The store
// generates the ?ref= attribution code at create; the row starts
// PENDING_APPROVAL, so the success panel shows the code immediately
// but states plainly that the link attributes orders only once the
// reseller is ACTIVE. Responsive Wave R2: design-system styling
// (Card + token classes), matching the rebuilt page around it.
export function CreateResellerForm() {
  const { locale } = useLocale();
  const s = pick(locale, RESELLERS_STRINGS);
  const router = useRouter();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ name: string; code: string | null } | null>(null);

  // Same share-link base rule as the server table on this page.
  const appBaseUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setCreated(null);
    try {
      const res = await fetch("/api/v1/admin/resellers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim() }),
      });
      const body = (await res.json().catch(() => null)) as
        | {
            data?: { reseller?: { name: string; code: string | null } };
            error?: { code: string; message: string };
          }
        | null;
      if (res.ok && body?.data?.reseller) {
        setCreated({ name: body.data.reseller.name, code: body.data.reseller.code });
        setName("");
        setPhone("");
        router.refresh();
      } else {
        setError(
          apiErrorText(body?.error, locale, interpolate(s.createFailed, { status: res.status })),
        );
      }
    } catch {
      setError(s.networkError);
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "mt-1 block h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-ring";

  return (
    <Card>
      <h2 className="font-display text-base font-semibold text-text-main">{s.createTitle}</h2>
      <p className="mt-1 text-small text-text-muted">{s.createDesc}</p>
      <form onSubmit={onSubmit} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="min-w-[220px] flex-1 text-small font-semibold text-text-main">
          {s.nameLabel}
          <input
            className={inputCls}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={s.namePlaceholder}
            required
            minLength={2}
          />
        </label>
        <label className="min-w-[220px] flex-1 text-small font-semibold text-text-main">
          {s.phoneLabel}
          <input
            className={inputCls}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="01XXXXXXXXX"
            required
            inputMode="tel"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="h-11 rounded-xl bg-primary-strong px-5 text-sm font-semibold text-white shadow-xs transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? s.creating : s.createBtn}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
          {error}
        </p>
      )}
      {created && (
        <p role="status" className="mt-3 rounded-xl bg-success-soft px-3 py-2 text-small text-success-solid">
          {interpolate(s.createdMsg, { name: created.name })}
          {created.code ? <> {interpolate(s.createdCode, { code: created.code, link: `${appBaseUrl}/?ref=${created.code}` })}</> : null}
        </p>
      )}
    </Card>
  );
}
