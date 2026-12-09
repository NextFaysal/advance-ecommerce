"use client";

/**
 * Call stage (CD1) — the CENTRE zone: the agent's focus while a call
 * is in hand. Customer hero (name, phone with the EXACT existing
 * mask/reveal behaviour — phoneFull only ever renders when the API
 * sent it), timer hero, script card and the big outcome action set.
 *
 * Every control is wired to the shell's state/handlers verbatim:
 * note input, CALLBACK datetime picker (first click only opens it),
 * CANCELLED / WRONG_NUMBER two-step disposition arming, and the
 * outcome buttons themselves. In the idle state the stage shows the
 * claim prompt exactly as the monolith did.
 *
 * CD5 (Call Console redesign, presentation only): the stage is the
 * hero — bigger customer name, a dark timer panel with a CSS-only
 * waveform while IN_CALL (staggered animate-pulse bars, frozen under
 * prefers-reduced-motion), order/total/attempts as at-a-glance chips
 * (the same values the detail list carried — the list keeps the
 * remaining fields), outcome actions as large colour-coded cards
 * with icons + visible shortcut hints, and the script rendered as a
 * checklist (no step state exists, so no step is ever marked done —
 * the numbering is a reading aid, not tracking).
 */
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { OutcomeBadge, SourceChip } from "@/callcenter/components";
import { formatBdt } from "@/checkout/pricing";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { CALL_CENTER_STRINGS } from "../strings";
import {
  DISPOSITIONS,
  outcomeButtons,
  SOURCE_LABEL,
  bnDateTime,
  fillScript,
  fmtElapsed,
  whatsAppUrl,
  type CallOutcome,
  type ScriptStep,
  type TaskView,
} from "./shared";

export function OutcomeControls({
  busy,
  note,
  onNoteChange,
  callbackOpen,
  callbackAt,
  onCallbackAtChange,
  armedOutcome,
  disposition,
  onDispositionChange,
  onRecordOutcome,
  size = "lg",
}: {
  busy: boolean;
  note: string;
  onNoteChange: (v: string) => void;
  callbackOpen: boolean;
  callbackAt: string;
  onCallbackAtChange: (v: string) => void;
  armedOutcome: CallOutcome | null;
  disposition: string;
  onDispositionChange: (v: string) => void;
  onRecordOutcome: (outcome: CallOutcome) => void;
  size?: "lg" | "bar";
}) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  const buttons = outcomeButtons(locale);
  if (size === "bar") {
    return (
      <div className="flex snap-x gap-2 overflow-x-auto">
        {buttons.map((b, i) => (
          <button
            key={b.key}
            type="button"
            disabled={busy}
            aria-keyshortcuts={String(i + 1)}
            onClick={() => onRecordOutcome(b.key)}
            className={`flex min-h-11 shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 text-sm font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 ${b.className} ${
              b.key === "CALLBACK" && callbackOpen ? "ring-2 ring-inset ring-sky-200" : ""
            } ${armedOutcome === b.key ? "ring-2 ring-inset ring-white" : ""}`}
          >
            <Icon name={b.icon} size={17} className="shrink-0" />
            {b.key === "CALLBACK" && callbackOpen
              ? s.callbackConfirmBtn
              : armedOutcome === b.key
                ? `${b.label}${s.confirmSuffix}`
                : b.label}
            <kbd
              aria-hidden="true"
              className="ml-0.5 rounded border border-white/50 bg-black/20 px-1 font-mono text-[10px] font-semibold leading-4"
            >
              {i + 1}
            </kbd>
          </button>
        ))}
      </div>
    );
  }

  return (
    <>
      <label className="mt-4 block text-sm">
        <span className="text-text-muted">{s.noteLabel}</span>
        <input
          type="text"
          value={note}
          maxLength={500}
          onChange={(e) => onNoteChange(e.target.value)}
          className="mt-1 min-h-11 w-full rounded-xl border border-border bg-surface px-3 py-2 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          placeholder={s.notePlaceholder}
        />
      </label>

      {callbackOpen ? (
        <label className="mt-3 block text-sm">
          <span className="text-text-muted">{s.callbackTimeReqLabel}</span>
          <input
            type="datetime-local"
            value={callbackAt}
            onChange={(e) => onCallbackAtChange(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-xl border border-warning-solid bg-surface px-3 py-2 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          />
        </label>
      ) : null}

      {armedOutcome === "CANCELLED" || armedOutcome === "WRONG_NUMBER" ? (
        <label className="mt-3 block text-sm">
          <span className="text-text-muted">{s.dispositionLabel}</span>
          <select
            value={disposition}
            onChange={(e) => onDispositionChange(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-xl border border-border bg-surface px-3 py-2 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          >
            <option value="">{s.dispositionPlaceholder}</option>
            {DISPOSITIONS.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label[locale]}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-text-muted">
            {s.dispositionHelp}
          </span>
        </label>
      ) : null}

      <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {buttons.map((b, i) => (
          <button
            key={b.key}
            type="button"
            disabled={busy}
            aria-keyshortcuts={String(i + 1)}
            onClick={() => onRecordOutcome(b.key)}
            className={`flex min-h-14 items-center gap-3 rounded-2xl px-4 py-3 text-left shadow-sm disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 ${b.className} ${
              b.key === "CALLBACK" && callbackOpen ? "ring-2 ring-inset ring-sky-200" : ""
            } ${armedOutcome === b.key ? "ring-2 ring-inset ring-white" : ""} ${
              b.key === "CONFIRMED" ? "sm:col-span-2" : ""
            }`}
          >
            <Icon name={b.icon} size={22} className="shrink-0" />
            <span className="min-w-0 flex-1 text-base font-semibold leading-snug">
              {b.key === "CALLBACK" && callbackOpen
                ? s.callbackConfirmBtn
                : armedOutcome === b.key
                  ? `${b.label}${s.confirmSuffix}`
                  : b.label}
            </span>
            <kbd
              aria-hidden="true"
              className="shrink-0 rounded border border-white/50 bg-black/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-4"
            >
              {i + 1}
            </kbd>
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-text-muted">
        {s.outcomeHelp}
      </p>
      <p className="mt-1.5 text-xs text-text-muted">
        {s.outcomeKeyboardHelp}
      </p>
    </>
  );
}

/** CD5: CSS-only call waveform — staggered opacity pulses on
 *  emerald bars beside the timer while a call is live. Purely
 *  decorative (aria-hidden); frozen under prefers-reduced-motion. */
function Waveform() {
  const bars = [10, 18, 8, 22, 13, 20, 9, 16];
  return (
    <div aria-hidden="true" className="flex h-6 items-end gap-[3px]">
      {bars.map((h, i) => (
        <span
          key={i}
          className="w-[3px] animate-pulse rounded-full bg-emerald-400 motion-reduce:animate-none"
          style={{ height: `${h}px`, animationDelay: `${i * 140}ms`, animationDuration: "900ms" }}
        />
      ))}
    </div>
  );
}

export function CallStage({
  current,
  script,
  elapsedSec,
  busy,
  note,
  onNoteChange,
  callbackOpen,
  callbackAt,
  onCallbackAtChange,
  armedOutcome,
  disposition,
  onDispositionChange,
  onRecordOutcome,
}: {
  current: TaskView | null;
  script: ScriptStep[];
  elapsedSec: number;
  busy: boolean;
  note: string;
  onNoteChange: (v: string) => void;
  callbackOpen: boolean;
  callbackAt: string;
  onCallbackAtChange: (v: string) => void;
  armedOutcome: CallOutcome | null;
  disposition: string;
  onDispositionChange: (v: string) => void;
  onRecordOutcome: (outcome: CallOutcome) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CALL_CENTER_STRINGS);
  if (!current) {
    return <EmptyState title={s.noCallTitle} description={s.noCallText} />;
  }

  const wa = whatsAppUrl(current, locale);

  // At-a-glance delivery address (claim / next-task / current-task
  // views only — list-sourced views carry no address and show no
  // line). Same comma format as the Customer 360 panel; empty parts
  // are skipped, and an all-empty address renders nothing.
  const addressText = current.address
    ? [
        current.address.addressLine,
        current.address.union,
        current.address.upazila,
        current.address.district,
        current.address.division,
      ]
        .filter((p): p is string => typeof p === "string" && p.trim() !== "")
        .join(", ")
    : "";

  return (
    <div className="rounded-2xl border-2 border-brand-ink/25 bg-brand-soft/40 p-4">
      {/* Customer hero + timer */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-brand-ink">
            {s.currentCall}
          </h3>
          <p className="mt-1 truncate text-3xl font-bold tracking-tight">{current.customerName}</p>
          <p className="mt-0.5 text-lg font-medium">
            {current.phoneFull ? (
              <a className="rounded-sm text-brand-700 dark:text-brand-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300" href={`tel:${current.phoneFull}`}>
                {current.phoneFull}
              </a>
            ) : (
              <>
                {current.phoneMasked}
                <span className="ml-2 align-middle text-xs font-normal text-text-muted">
                  {s.noFullPhonePermission}
                </span>
              </>
            )}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <SourceChip source={current.source} lang={locale} />
            {current.lastOutcome ? <OutcomeBadge outcome={current.lastOutcome} lang={locale} /> : null}
          </div>
        </div>
        {current.status === "IN_CALL" ? (
          <div className="flex items-center gap-3.5 rounded-2xl bg-slate-900 px-4 py-3 shadow-md">
            <Waveform />
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
                {s.callDuration}
              </p>
              <p className="font-mono text-3xl font-bold tabular-nums leading-none text-white">
                {fmtElapsed(elapsedSec)}
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {/* CD5: at-a-glance chips — order, total, attempts (the values
          the detail list below used to repeat; it now keeps only
          the remaining fields). */}
      <div className="mt-3 flex flex-wrap gap-2">
        {current.orderNo ? (
          <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-brand-ink/15 bg-card px-3 py-1.5 text-sm font-medium shadow-xs">
            <Icon name="package" size={15} className="shrink-0 text-text-muted" />
            {s.fieldOrder} {current.orderNo}
          </span>
        ) : null}
        {current.orderTotalPoisha > 0 ? (
          <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-brand-ink/15 bg-card px-3 py-1.5 text-sm font-semibold shadow-xs">
            <Icon name="banknote" size={15} className="shrink-0 text-text-muted" />
            {s.total} {formatBdt(current.orderTotalPoisha)}
          </span>
        ) : null}
        <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-brand-ink/15 bg-card px-3 py-1.5 text-sm font-medium shadow-xs">
          <Icon name="refresh-ccw" size={15} className="shrink-0 text-text-muted" />
          {s.prevAttempts} {interpolate(s.attemptsText, { n: current.attempts })}
        </span>
      </div>

      {/* Delivery address at a glance — one compact muted line,
          truncated on narrow screens (the full address stays in the
          Customer 360 panel). Absent when the view carries none. */}
      {addressText ? (
        <p className="mt-2 flex items-center gap-1.5 text-sm text-text-muted">
          <Icon name="map-pin" size={15} className="shrink-0" />
          <span className="min-w-0 truncate">{addressText}</span>
        </p>
      ) : null}

      <dl className="mt-3 grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-text-muted">{s.fieldType}</dt>
          <dd>{SOURCE_LABEL[current.source][locale]}</dd>
        </div>
        {current.lastOutcome ? (
          <div>
            <dt className="text-text-muted">{s.lastOutcome}</dt>
            <dd>{current.lastOutcome}</dd>
          </div>
        ) : null}
        {current.note ? (
          <div>
            <dt className="text-text-muted">{s.taskNote}</dt>
            <dd>{current.note}</dd>
          </div>
        ) : null}
        {current.nextAttemptAt ? (
          <div>
            <dt className="text-text-muted">{s.nextAttemptAuto}</dt>
            <dd>{bnDateTime(current.nextAttemptAt, locale)}</dd>
          </div>
        ) : null}
      </dl>

      {wa ? (
        <a
          href={wa}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex min-h-11 items-center rounded-xl bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          {s.whatsappSend}
        </a>
      ) : null}

      {/* Script card */}
      {(current.script?.steps ?? script).length > 0 ? (
        <details className="mt-3 rounded-xl border border-border/60 bg-card p-3 shadow-xs" open>
          <summary className="cursor-pointer rounded-sm text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
            {s.scriptCardTitle}{current.script ? ` — ${current.script.version}` : ""}
          </summary>
          <ol className="mt-2.5 space-y-2">
            {(current.script?.steps ?? script).map((step, i) => (
              <li key={step.key} className="flex gap-2.5 text-sm">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-brand-ink/30 bg-brand-soft font-mono text-[11px] font-semibold tabular-nums text-brand-ink"
                >
                  {i + 1}
                </span>
                <span className="leading-relaxed">
                  {fillScript(locale === "en" && step.promptEn ? step.promptEn : step.promptBn, current)}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}

      <OutcomeControls
        busy={busy}
        note={note}
        onNoteChange={onNoteChange}
        callbackOpen={callbackOpen}
        callbackAt={callbackAt}
        onCallbackAtChange={onCallbackAtChange}
        armedOutcome={armedOutcome}
        disposition={disposition}
        onDispositionChange={onDispositionChange}
        onRecordOutcome={onRecordOutcome}
      />
    </div>
  );
}

/**
 * Mobile sticky outcome bar (CD1) — the same outcome buttons within
 * thumb reach while the agent scrolls the stage/context on a phone.
 * Identical handler + shared shell state; it hides itself while the
 * CALLBACK picker or a disposition is armed, because confirming those
 * needs the stage's input block (one submit path, no duplicates).
 *
 * CD5 fix: below md the admin shell's own mobile bottom nav (fixed,
 * 65px) occupies the bottom strip — the bar now sits directly above
 * it (bottom 68px) instead of underneath it, where the nav
 * intercepted every tap. From md up the shell nav is hidden and the
 * bar returns to bottom-0. The shell adds the matching bottom
 * padding to the workbench section while a call is in hand.
 */
export function MobileOutcomeBar({
  current,
  busy,
  callbackOpen,
  armedOutcome,
  note,
  callbackAt,
  disposition,
  onNoteChange,
  onCallbackAtChange,
  onDispositionChange,
  onRecordOutcome,
}: {
  current: TaskView | null;
  busy: boolean;
  callbackOpen: boolean;
  armedOutcome: CallOutcome | null;
  note: string;
  callbackAt: string;
  disposition: string;
  onNoteChange: (v: string) => void;
  onCallbackAtChange: (v: string) => void;
  onDispositionChange: (v: string) => void;
  onRecordOutcome: (outcome: CallOutcome) => void;
}) {
  if (!current || callbackOpen || armedOutcome) return null;
  return (
    <div className="fixed inset-x-0 bottom-[68px] z-40 border-t border-border bg-surface/95 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-2px_10px_rgba(0,0,0,0.08)] backdrop-blur md:bottom-0 xl:hidden">
      <OutcomeControls
        size="bar"
        busy={busy}
        note={note}
        onNoteChange={onNoteChange}
        callbackOpen={callbackOpen}
        callbackAt={callbackAt}
        onCallbackAtChange={onCallbackAtChange}
        armedOutcome={armedOutcome}
        disposition={disposition}
        onDispositionChange={onDispositionChange}
        onRecordOutcome={onRecordOutcome}
      />
    </div>
  );
}
