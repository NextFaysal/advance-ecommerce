"use client";
// Schedule editor — wave 4E (CMS scheduled auto-publish).
// The content page's page/post list above is read-only; create/edit
// of titles/bodies happens through the Pages API. This panel is the
// one status control the page was missing: per item, staff can pick
// draft / published / scheduled and — for scheduled — the publish
// time (datetime-local, Dhaka wall-clock). Saves go through the
// SAME Pages API (PUT /api/v1/admin/pages/[id]) with the item's
// full current payload, changing only status + scheduledAt; the
// store persists scheduledAt while SCHEDULED and clears it when the
// item leaves SCHEDULED. Due items are then flipped to PUBLISHED by
// the worker's cms-scheduled-publish sweep (every 5 minutes), with
// publishedAt = the scheduled time set here.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, intlLocale, pick, type Locale } from "@/i18n/locale";
import { CONTENT_STRINGS, type ContentStrings } from "./strings";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CmsPage } from "@/reports/cms";
import { apiErrorText } from "@/admin/api-error";

const inputCls = "h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-ring";

/** datetime-local value (Dhaka wall-clock) -> ISO instant. Dhaka is
 *  UTC+6 year-round (no DST) — same helper as the campaign manager. */
function dhakaLocalToIso(local: string): string {
  return new Date(`${local}:00+06:00`).toISOString();
}

/** ISO instant -> datetime-local value in Dhaka wall-clock. */
function isoToDhakaLocal(iso: string): string {
  return new Date(new Date(iso).getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

function formatDhaka(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: "Asia/Dhaka",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

type Status = CmsPage["status"];

function ScheduleRow({ item, s, locale }: { item: CmsPage; s: ContentStrings; locale: Locale }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>(item.status);
  const [whenLocal, setWhenLocal] = useState<string>(
    item.scheduledAt ? isoToDhakaLocal(item.scheduledAt) : "",
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save() {
    if (status === "scheduled" && !whenLocal) {
      setMessage(s.scheduleNeedTime);
      return;
    }
    setSaving(true);
    setMessage(null);
    const body = {
      kind: item.kind,
      slug: item.slug,
      titleBn: item.titleBn,
      titleEn: item.titleEn,
      bodyBn: item.bodyBn,
      bodyEn: item.bodyEn,
      status,
      scheduledAt: status === "scheduled" && whenLocal ? dhakaLocalToIso(whenLocal) : null,
      category: item.category,
      tags: item.tags,
      seo: { title: item.seo.title, description: item.seo.description },
    };
    try {
      const res = await fetch(`/api/v1/admin/pages/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        setMessage(interpolate(s.scheduleFailed, { msg: apiErrorText(data.error, locale, String(res.status))}));
        return;
      }
      setMessage(s.scheduleSaved);
      router.refresh();
    } catch {
      setMessage(s.scheduleFailedNetwork);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 border-b border-border py-3 last:border-b-0 md:flex-row md:items-end">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-text-main">{item.titleBn}</p>
        <p className="text-xs text-text-muted">
          {item.kind === "page" ? `/pages/${item.slug}` : `/blog/${item.slug}`} ·{" "}
          {item.scheduledAt
            ? interpolate(s.scheduleCurrent, { when: formatDhaka(item.scheduledAt, locale) })
            : s.scheduleNone}
        </p>
      </div>
      <label className="block md:w-44">
        <span className="mb-1 block text-xs font-medium text-text-muted">{s.colStatus}</span>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as Status)}
          className={inputCls}
        >
          <option value="draft">{s.statusDraft}</option>
          <option value="published">{s.statusPublished}</option>
          <option value="scheduled">{s.statusScheduled}</option>
        </select>
      </label>
      <label className="block md:w-60">
        <span className="mb-1 block text-xs font-medium text-text-muted">{s.scheduleWhen}</span>
        <input
          type="datetime-local"
          value={whenLocal}
          disabled={status !== "scheduled"}
          onChange={(e) => setWhenLocal(e.target.value)}
          className={`${inputCls} disabled:opacity-50`}
        />
      </label>
      <Button type="button" onClick={save} disabled={saving}>
        {saving ? s.scheduleSaving : s.scheduleSave}
      </Button>
      {message ? (
        <p className="text-sm text-text-muted md:self-center" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}

export default function ScheduleEditor({ items }: { items: CmsPage[] }) {
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  if (items.length === 0) return null;
  return (
    <Card>
      <h3 className="font-display text-base font-semibold text-text-main">{s.scheduleTitle}</h3>
      <p className="mt-1 text-sm text-text-muted">{s.scheduleDesc}</p>
      <div className="mt-2">
        {items.map((item) => (
          <ScheduleRow key={item.id} item={item} s={s} locale={locale} />
        ))}
      </div>
    </Card>
  );
}
