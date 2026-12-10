"use client";

import { useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { RESELLERS_STRINGS } from "./strings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiErrorText } from "@/admin/api-error";

// Portal PIN set/reset (audit wave F1b). POSTs to
// /api/v1/admin/resellers/portal-pin (resellers.manage + module
// gate server-side); only the scrypt hash is stored and the action
// is audit-logged as resellers.portal_pin.set. The plaintext PIN is
// typed here once and never shown again — the admin tells the
// reseller out-of-band. A reseller with no PIN set cannot log in to
// the portal at all (fail closed), which is why the not-set state is
// shown as a warning badge rather than a neutral one.
export function PortalPinActions({
  resellerId,
  pinSet: initialPinSet,
}: {
  resellerId: string;
  pinSet: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, RESELLERS_STRINGS);
  const [pinSet, setPinSet] = useState(initialPinSet);
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"set" | "reset" | null>(null);

  async function onSave() {
    if (!/^\d{4,8}$/.test(pin)) {
      setError(s.pinInvalid);
      return;
    }
    setBusy(true);
    setError("");
    setDone(null);
    try {
      const res = await fetch("/api/v1/admin/resellers/portal-pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resellerId, pin }),
      });
      const body = (await res.json().catch(() => null)) as
        | { data?: { wasSet: boolean }; error?: { code: string; message: string } }
        | null;
      if (res.ok && body?.data) {
        setDone(body.data.wasSet ? "reset" : "set");
        setPinSet(true);
        setPin("");
        setEditing(false);
      } else {
        setError(
          apiErrorText(body?.error, locale, interpolate(s.pinFailed, { status: res.status })),
        );
      }
    } catch {
      setError(s.networkError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={pinSet ? "success" : "warning"}>{pinSet ? s.pinSet : s.pinNotSet}</Badge>
        {!editing ? (
          <Button type="button" variant="outline" onClick={() => { setEditing(true); setDone(null); setError(""); }}>
            {pinSet ? s.pinResetBtn : s.pinSetBtn}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-small font-semibold text-text-main">
            {s.pinLabel}
            <input
              className="mt-1 block h-11 w-40 rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-brand-500"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/[^\d]/g, "").slice(0, 8))}
              maxLength={8}
            />
          </label>
          <Button type="button" disabled={busy || pin.length < 4} onClick={onSave}>
            {busy ? s.pinSaving : s.pinSave}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => { setEditing(false); setPin(""); setError(""); }}
          >
            {s.pinCancel}
          </Button>
        </div>
      ) : null}
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="rounded-xl bg-success-soft px-3 py-2 text-small text-success-solid">
          {done === "reset" ? s.pinDoneReset : s.pinDoneSet}
        </p>
      )}
    </div>
  );
}
