"use client";

/**
 * Queue rail (CD1) — the LEFT zone of the workbench workspace.
 *
 * Contents (same data the monolith had): the unassigned-pool summary,
 * the claim-next action and the offered next task as a CD0 TaskCard,
 * plus the manual-task form (passed in as children by the shell,
 * which owns its state). On desktop this is a static column; on
 * mobile it becomes a slide-in drawer toggled from the shell header —
 * the content and handlers are identical in both modes.
 *
 * CD5 (Call Console redesign, presentation only): the offered task
 * carries a priority colour chip (the view's `priority` value —
 * 40 rescue / 30 confirmation / 20 abandoned / 10 manual) and, when
 * its callback time has passed, a pulsing overdue marker. The new
 * MobileQueueRow below is the phone-first summary of this rail: a
 * horizontal snap-scroll row (count + claim, next task, manual-task
 * entry into the same drawer) rendered by the shell above the stage
 * under xl. Same handlers everywhere — nothing is re-implemented.
 *
 * Waiting time (follow-up wave): CallTaskView now carries the
 * persisted `createdAt`, so the offered task shows how long it has
 * been waiting ("অপেক্ষা ১২ মিনিট" / "Waiting 12m"), phrased by the
 * supervisor board's ageLabel. The label re-renders on a 30s LOCAL
 * interval only — no extra network poll; the queue data itself
 * still refreshes on the shell's existing cadence. Callback tasks
 * keep their callback-time/overdue badge instead (no duplication).
 */
import { useEffect, useState, type ReactNode } from "react";
import { SlaChip, TaskCard } from "@/callcenter/components";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { CALL_CENTER_STRINGS } from "../strings";
import { ageLabel } from "../supervisor/board-ui";
import { SOURCE_LABEL, type TaskView } from "./shared";

/** Local clock for time-derived labels: re-render every 30s so a
 *  waiting label ages while the page sits open. Deliberately NOT a
 *  fetch — the shell owns all queue polling. */
function useNowMs(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(iv);
  }, [intervalMs]);
  return now;
}

/** "অপেক্ষা ১২ মিনিট" / "Waiting 12m" for a QUEUED task, derived
 *  from its persisted createdAt. Renders nothing for callback tasks
 *  (their row already carries the callback time + overdue badge)
 *  and for unparseable timestamps. */
export function WaitingChip({ task }: { task: TaskView }) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  const now = useNowMs();
  if (task.status !== "QUEUED" || task.callbackAt) return null;
  const createdMs = Date.parse(task.createdAt);
  if (Number.isNaN(createdMs)) return null;
  const mins = Math.max(0, Math.floor((now - createdMs) / 60_000));
  return (
    <span className="inline-flex items-center gap-1 text-xs text-text-muted">
      <Icon name="clock" size={12} />
      {s.waitingWord} {ageLabel(mins, locale)}
    </span>
  );
}

/** Priority colour chip — tone steps down with the priority value
 *  (danger → warning → info → muted), label from the dictionary. */
export function PriorityChip({ priority }: { priority: number }) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  const tone =
    priority >= 40
      ? "bg-danger-soft text-danger"
      : priority >= 30
        ? "bg-warning-soft text-warning-solid"
        : priority >= 20
          ? "bg-info-soft text-info-solid"
          : "bg-surface-2 text-text-muted";
  const label =
    priority >= 40
      ? s.priorityUrgent
      : priority >= 30
        ? s.priorityHigh
        : priority >= 20
          ? s.priorityNormal
          : s.priorityLow;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

/** Pulsing overdue dot (CSS-only; frozen under reduced motion). */
export function OverduePulse() {
  return (
    <span aria-hidden="true" className="relative flex h-2 w-2 shrink-0">
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75 motion-reduce:animate-none" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-600" />
    </span>
  );
}

function isOverdueCallback(task: TaskView): boolean {
  return !!task.callbackAt && Date.parse(task.callbackAt) < Date.now();
}

export function QueueRail({
  unassignedCount,
  upNext,
  current,
  busy,
  onClaimNext,
  onClaimTask,
  open,
  onClose,
  children,
}: {
  unassignedCount: number;
  upNext: TaskView | null;
  current: TaskView | null;
  busy: boolean;
  onClaimNext: () => void;
  onClaimTask: (taskId: string) => void;
  open: boolean;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  return (
    <div
      className={
        open
          ? "fixed inset-0 z-50 xl:static xl:z-auto"
          : "hidden xl:block"
      }
    >
      {open ? (
        <button
          type="button"
          aria-label={s.closeQueueAria}
          onClick={onClose}
          className="absolute inset-0 bg-slate-900/50 xl:hidden"
        />
      ) : null}
      <aside className="relative flex h-full w-[86vw] max-w-xs flex-col gap-4 overflow-y-auto bg-card p-4 shadow-xl xl:h-auto xl:w-auto xl:max-w-none xl:bg-transparent xl:p-0 xl:shadow-none">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-text-muted">
            {s.queueHeading}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-9 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-main hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 xl:hidden"
          >
            {s.closeButton}
          </button>
        </div>

        <div className="rounded-xl border border-border/60 bg-surface-2 p-3">
          <p className="text-sm text-text-muted">{s.unassignedLabel}</p>
          <p className="tnum mt-0.5 font-display text-3xl font-bold tabular-nums text-text-main">{unassignedCount}{s.countSuffix}</p>
        </div>

        {!current ? (
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={onClaimNext}
              className="brand-gradient w-full rounded-xl px-4 py-3 text-sm font-semibold text-white shadow-glow hover:brightness-105 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
            >
              {s.claimNext}
            </button>
            {upNext ? (
              <div className="mt-3">
                <p className="mb-1.5 text-sm font-medium">{s.nextTaskReady}</p>
                <TaskCard
                  task={upNext}
                  lang={locale}
                  actions={
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onClaimTask(upNext.id)}
                      className="brand-gradient min-h-11 rounded-xl px-3.5 py-1.5 text-sm font-medium text-white shadow-glow hover:brightness-105 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
                    >
                      {s.claimThisCall}
                    </button>
                  }
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <PriorityChip priority={upNext.priority} />
                  <span className="text-xs text-text-muted">{SOURCE_LABEL[upNext.source][locale]}</span>
                  <WaitingChip task={upNext} />
                  {isOverdueCallback(upNext) ? (
                    <>
                      <OverduePulse />
                      <SlaChip state="overdue" lang={locale} />
                    </>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="mt-3 text-sm text-text-muted">
                {s.noTasksNow}
              </p>
            )}
          </div>
        ) : (
          <p className="rounded-xl border border-brand-ink/25 bg-brand-soft p-3 text-sm text-brand-ink">
            {s.callInProgressNote}
          </p>
        )}

        {children}
      </aside>
    </div>
  );
}

/**
 * Mobile queue row (CD5) — the rail compressed into a horizontal
 * snap-scroll card row for phones/tablets (the shell renders it
 * above the stage, xl:hidden): unassigned count + claim-next, the
 * offered next task with its priority chip, and a manual-task card
 * that opens the full drawer (where the form lives). All actions
 * call the shell's handlers verbatim; while a call is in hand the
 * row collapses to the in-progress note.
 */
export function MobileQueueRow({
  unassignedCount,
  upNext,
  current,
  busy,
  onClaimNext,
  onClaimTask,
  onOpenQueue,
}: {
  unassignedCount: number;
  upNext: TaskView | null;
  current: TaskView | null;
  busy: boolean;
  onClaimNext: () => void;
  onClaimTask: (taskId: string) => void;
  onOpenQueue: () => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  if (current) {
    return (
      <p className="rounded-2xl border border-brand-ink/25 bg-brand-soft p-3 text-sm text-brand-ink">
        {s.callInProgressNote}
      </p>
    );
  }
  return (
    <div className="flex snap-x gap-3 overflow-x-auto pb-1">
      <div className="w-56 shrink-0 snap-start rounded-2xl border border-border/60 bg-card p-3.5 shadow-xs">
        <p className="text-xs font-medium text-text-muted">{s.unassignedLabel}</p>
        <p className="tnum mt-0.5 font-display text-3xl font-bold tabular-nums text-text-main">
          {unassignedCount}
          {s.countSuffix}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={onClaimNext}
          className="brand-gradient mt-2.5 min-h-11 w-full rounded-xl px-3 text-sm font-semibold text-white shadow-glow hover:brightness-105 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          {s.claimNext}
        </button>
      </div>

      {upNext ? (
        <div className="w-72 shrink-0 snap-start">
          <TaskCard
            task={upNext}
            lang={locale}
            actions={
              <button
                type="button"
                disabled={busy}
                onClick={() => onClaimTask(upNext.id)}
                className="brand-gradient min-h-11 rounded-xl px-3.5 py-1.5 text-sm font-medium text-white shadow-glow hover:brightness-105 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
              >
                {s.claimThisCall}
              </button>
            }
          />
          <div className="mt-2 flex flex-wrap items-center gap-2 px-0.5">
            <PriorityChip priority={upNext.priority} />
            <span className="text-xs text-text-muted">{SOURCE_LABEL[upNext.source][locale]}</span>
            <WaitingChip task={upNext} />
            {isOverdueCallback(upNext) ? (
              <>
                <OverduePulse />
                <SlaChip state="overdue" lang={locale} />
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex w-56 shrink-0 snap-start items-center rounded-2xl border border-border/60 bg-card p-3.5 text-sm text-text-muted shadow-xs">
          {s.noTasksNow}
        </div>
      )}

      <button
        type="button"
        onClick={onOpenQueue}
        className="flex min-h-11 w-44 shrink-0 snap-start flex-col items-start justify-center gap-1.5 rounded-2xl border border-dashed border-border bg-surface-2 p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      >
        <Icon name="plus" size={18} className="text-text-muted" />
        <span className="text-sm font-medium text-text-main">{s.manualTitle}</span>
      </button>
    </div>
  );
}
