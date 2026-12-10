"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { Toast } from "@/components/ui/toast";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";
import { formatBytes } from "./media-detail-drawer";
import { apiErrorText } from "@/admin/api-error";

// Orphan sweep (wave M3) — POST /api/v1/admin/media/orphan-sweep
// compares the bucket's `media/` objects with the keys the library
// DB tracks and reports both directions. Orphans the admin ticks
// can be deleted here; the server re-computes the orphan set at
// delete time (orphan-delete route), so this report alone never
// authorises a deletion. Missing objects are report-only.

interface OrphanedObject {
  key: string;
  sizeBytes: number;
}

interface MissingObject {
  assetId: string;
  filename: string;
  storageKey: string;
  trashed: boolean;
}

interface SweepReport {
  orphanedObjects: OrphanedObject[];
  missingObjects: MissingObject[];
  counts: {
    bucketObjects: number;
    trackedKeys: number;
    liveAssets: number;
    trashedAssets: number;
    orphaned: number;
    missing: number;
  };
}

export function MediaOrphanSweep({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);
  const [report, setReport] = useState<SweepReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const runSweep = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/media/orphan-sweep", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { report?: SweepReport };
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.sweepFailed, { status: res.status })));
      }
      const next = body.data?.report ?? null;
      setReport(next);
      setChecked(new Set((next?.orphanedObjects ?? []).map((o) => o.key)));
    } catch (e) {
      setError(apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [s]);

  useEffect(() => {
    if (open) void runSweep();
  }, [open, runSweep]);

  function toggle(key: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function deleteSelected() {
    const keys = [...checked];
    setConfirmDelete(false);
    setDeleting(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/media/orphan-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keys }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { results?: { key: string; ok: boolean }[]; deleted?: number };
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.sweepDeleteFailed, { status: res.status })));
      }
      const results = body.data?.results ?? [];
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      if (okCount > 0) {
        setNotice({ tone: "success", text: interpolate(s.sweepDeletedCount, { count: okCount }) });
      }
      if (failCount > 0) {
        setNotice({ tone: "error", text: interpolate(s.sweepDeleteFailedCount, { count: failCount }) });
      }
      // Re-run the sweep so the panel shows the post-delete truth.
      await runSweep();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Modal open={open} onClose={onClose} title={s.sweepTitle}>
        <div className="grid max-h-[70vh] gap-4 overflow-y-auto pr-1">
          {loading ? (
            <p className="text-sm text-text-muted">{s.sweepRunning}</p>
          ) : error ? (
            <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-text-main">
              {error}
            </div>
          ) : report ? (
            <>
              <p className="text-sm text-text-muted">
                {interpolate(s.sweepCounts, {
                  bucket: report.counts.bucketObjects,
                  tracked: report.counts.trackedKeys,
                  live: report.counts.liveAssets,
                  trashed: report.counts.trashedAssets,
                })}
              </p>

              <div className="grid gap-2">
                <h3 className="text-sm font-semibold text-text-main">
                  {interpolate(s.sweepOrphansTitle, { count: report.orphanedObjects.length })}
                </h3>
                {report.orphanedObjects.length === 0 ? (
                  <p className="text-sm text-text-muted">{s.sweepNoOrphans}</p>
                ) : (
                  <>
                    <ul className="grid max-h-56 gap-1 overflow-y-auto">
                      {report.orphanedObjects.map((o) => (
                        <li key={o.key}>
                          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-surface-2">
                            <input
                              type="checkbox"
                              className="h-5 w-5 shrink-0 accent-brand-600"
                              checked={checked.has(o.key)}
                              onChange={() => toggle(o.key)}
                              aria-label={o.key}
                            />
                            <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-main" title={o.key}>
                              {o.key}
                            </span>
                            <span className="tnum shrink-0 text-xs text-text-muted">{formatBytes(o.sizeBytes)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <div>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={checked.size === 0 || deleting}
                        onClick={() => setConfirmDelete(true)}
                      >
                        {s.sweepDeleteSelected} ({checked.size})
                      </Button>
                    </div>
                  </>
                )}
              </div>

              <div className="grid gap-2">
                <h3 className="text-sm font-semibold text-text-main">
                  {interpolate(s.sweepMissingTitle, { count: report.missingObjects.length })}
                </h3>
                {report.missingObjects.length === 0 ? (
                  <p className="text-sm text-text-muted">{s.sweepNoMissing}</p>
                ) : (
                  <ul className="grid max-h-56 gap-1 overflow-y-auto">
                    {report.missingObjects.map((m) => (
                      <li key={m.assetId} className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-2 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-text-main" title={m.filename}>
                            {m.filename}
                            {m.trashed ? (
                              <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-text-muted">
                                {s.sweepTrashedTag}
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate font-mono text-xs text-text-muted" title={m.storageKey}>
                            {m.storageKey}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : null}

          {notice ? <Toast tone={notice.tone}>{notice.text}</Toast> : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => void runSweep()}>
              <Icon name="refresh-ccw" size={15} /> {s.refresh}
            </Button>
            <span className="flex-1" />
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              {s.sweepClose}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={s.sweepDeleteConfirmTitle}
        onConfirm={() => void deleteSelected()}
      >
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.sweepDeleteConfirmBody, { count: checked.size })}
          </p>
        </div>
      </Modal>
    </>
  );
}
