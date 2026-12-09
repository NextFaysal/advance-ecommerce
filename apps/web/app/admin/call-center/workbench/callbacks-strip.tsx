"use client";

/**
 * Callbacks strip (CD1) — the due-callback alert row and the
 * "my callbacks" row, full-width above the workspace grid.
 *
 * Behaviour is the monolith's, unchanged: both lists render in the
 * exact order the queue GET returned them (the server sorts; this
 * component never re-sorts), the claim button appears only while no
 * task is in hand (an agent mid-call is never offered a second claim),
 * and each row is a CD0 TaskCard.
 *
 * CD5 (Call Console redesign, presentation only): the due state is
 * now a countdown badge — how many minutes the callback is overdue
 * (the supervisor board's callbackOverdueLabel wording) with a
 * pulsing marker — replacing the CD1 SlaChip here, because the exact
 * overdue amount is what an agent acts on. Amber = due section,
 * sky = mine, exactly as before.
 */
import { TaskCard } from "@/callcenter/components";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { CALL_CENTER_STRINGS } from "../strings";
import { OverduePulse } from "./queue-rail";
import { bnDateTime, type TaskView } from "./shared";

function CallbackRow({
  task,
  current,
  busy,
  onClaimTask,
  accent,
  locale,
}: {
  task: TaskView;
  current: TaskView | null;
  busy: boolean;
  onClaimTask: (taskId: string) => void;
  accent: "amber" | "sky";
  locale: Locale;
}) {
  const s = pick(locale, CALL_CENTER_STRINGS);
  // CD5: minutes overdue for the countdown badge — the workbench
  // payload carries no SLA thresholds, so the threshold-free rule
  // stands: callbackAt < now means due, and the badge says by how
  // much (at least 1 minute once past the scheduled time).
  const overdueMins =
    task.callbackAt && Date.parse(task.callbackAt) < Date.now()
      ? Math.max(1, Math.floor((Date.now() - Date.parse(task.callbackAt)) / 60_000))
      : null;
  return (
    <li className="w-72 shrink-0 snap-start">
      <TaskCard
        task={task}
        lang={locale}
        actions={
          !current ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onClaimTask(task.id)}
              className={`min-h-11 rounded-xl px-3.5 text-sm font-semibold text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 ${
                accent === "amber"
                  ? "bg-amber-700 hover:bg-amber-800"
                  : "bg-sky-700 hover:bg-sky-800"
              }`}
            >
              {s.claimThisCall}
            </button>
          ) : undefined
        }
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-2 px-0.5">
        {overdueMins !== null ? (
          <span className="inline-flex items-center gap-1.5">
            <OverduePulse />
            <span className="rounded-full bg-danger px-2.5 py-1 text-[11px] font-bold tabular-nums text-white dark:bg-rose-600">
              {interpolate(s.callbackOverdueLabel, { mins: overdueMins })}
            </span>
          </span>
        ) : null}
        {task.callbackAt ? (
          <span className="inline-flex items-center gap-1 text-xs text-text-muted">
            <Icon name="clock" size={13} className="shrink-0" />
            {s.callbackTimePrefix} {bnDateTime(task.callbackAt, locale)}
          </span>
        ) : null}
      </div>
    </li>
  );
}

export function CallbacksStrip({
  dueCallbacks,
  myCallbacks,
  current,
  busy,
  onClaimTask,
}: {
  dueCallbacks: TaskView[];
  myCallbacks: TaskView[];
  current: TaskView | null;
  busy: boolean;
  onClaimTask: (taskId: string) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  if (dueCallbacks.length === 0 && myCallbacks.length === 0) return null;
  return (
    <div className="space-y-3">
      {dueCallbacks.length > 0 ? (
        <div className="rounded-2xl border border-warning-solid/40 bg-warning-soft p-3">
          <h3 className="font-display text-sm font-semibold text-warning-solid">
            {interpolate(s.dueCallbacksTitle, { count: dueCallbacks.length })}
          </h3>
          <ul className="mt-2 flex snap-x gap-3 overflow-x-auto pb-1">
            {dueCallbacks.map((t) => (
              <CallbackRow
                key={t.id}
                task={t}
                current={current}
                busy={busy}
                onClaimTask={onClaimTask}
                accent="amber"
                locale={locale}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {myCallbacks.length > 0 ? (
        <div className="rounded-2xl border border-info-solid/40 bg-info-soft p-3">
          <h3 className="font-display text-sm font-semibold text-info-solid">
            {interpolate(s.myCallbacksTitle, { count: myCallbacks.length })}
          </h3>
          <ul className="mt-2 flex snap-x gap-3 overflow-x-auto pb-1">
            {myCallbacks.map((t) => (
              <CallbackRow
                key={t.id}
                task={t}
                current={current}
                busy={busy}
                onClaimTask={onClaimTask}
                accent="sky"
                locale={locale}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
