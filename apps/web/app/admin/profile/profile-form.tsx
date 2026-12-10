"use client";

// Self-service display-name form — PATCH /api/v1/admin/profile
// (target is always the session user server-side). On success the
// shared staff-identity cache is dropped so the shell avatar/name
// update without a reload.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/i18n/LocaleProvider";
import { apiErrorText } from "@/admin/api-error";
import { refreshStaffSession } from "@/admin/staff-identity";
import { PROFILE_STRINGS } from "./strings";

export function ProfileForm({
  initialName,
  identifier,
  role,
}: {
  initialName: string;
  identifier: string;
  role: string;
}) {
  const { locale } = useLocale();
  const t = PROFILE_STRINGS[locale];
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function handleSave() {
    const trimmed = name.trim();
    if (trimmed === "" || [...trimmed].length > 80) {
      setNotice({ tone: "error", text: t.nameRequired });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = (await res.json().catch(() => null)) as
        | { data?: { member?: { name?: string }; changed?: boolean }; error?: { code?: string; message?: string } }
        | null;
      if (!res.ok || json?.data?.member === undefined) {
        setNotice({ tone: "error", text: apiErrorText(json?.error, locale, t.saveFailed) });
      } else {
        setName(json.data.member.name ?? trimmed);
        setNotice({ tone: "ok", text: json.data.changed ? t.saved : t.unchanged });
        refreshStaffSession();
      }
    } catch {
      setNotice({ tone: "error", text: t.connectError });
    }
    setBusy(false);
  }

  return (
    <div>
      <dl className="mb-5 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-text-muted">{t.emailLabel}</dt>
          <dd className="mt-0.5 font-mono text-xs">{identifier || "—"}</dd>
        </div>
        <div>
          <dt className="text-text-muted">{t.roleLabel}</dt>
          <dd className="mt-0.5 font-medium">{role || "—"}</dd>
        </div>
      </dl>

      <label htmlFor="profile-name" className="block text-sm font-medium">
        {t.nameLabel}
      </label>
      <input
        id="profile-name"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSave();
        }}
        placeholder={t.namePlaceholder}
        autoComplete="name"
        className="mt-1.5 min-h-[44px] w-full max-w-md rounded-lg border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
      <p className="mt-1.5 text-xs leading-relaxed text-text-muted">{t.nameHint}</p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="button" disabled={busy} onClick={() => void handleSave()}>
          {busy ? t.saving : t.save}
        </Button>
        {notice ? (
          <p
            role={notice.tone === "error" ? "alert" : "status"}
            className={
              notice.tone === "error"
                ? "rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-950 dark:text-rose-300"
                : "rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
            }
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
