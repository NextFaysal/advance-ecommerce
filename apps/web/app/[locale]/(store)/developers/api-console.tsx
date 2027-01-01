"use client";

/**
 * Interactive half of /developers (wave M3 redesign): endpoint
 * search/filter + copy buttons. Data arrives as props from the
 * server page (API_ROUTE_REGISTRY, public + partner only) — this
 * component never fetches. Filter is plain substring match on
 * method/path/summary; groups with no match disappear, matching
 * groups auto-open while searching.
 */
import { useMemo, useState } from "react";

export interface ConsoleEntry {
  method: string;
  path: string;
  summary: string;
}
export interface ConsoleGroup {
  key: string;
  items: ConsoleEntry[];
}
export interface ConsoleSection {
  id: string;
  title: string;
  groups: ConsoleGroup[];
}

const METHOD_STYLES: Record<string, string> = {
  GET: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  POST: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300",
  PATCH: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  PUT: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  DELETE: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300",
};

export function CopyButton({
  value,
  label,
  copiedLabel,
  className = "",
}: {
  value: string;
  label: string;
  copiedLabel: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          /* clipboard unavailable — the text stays selectable */
        }
      }}
      className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 font-mono text-xs font-semibold text-text-muted transition-colors duration-fast hover:border-primary hover:text-primary-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9 ${className}`}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="9" y="9" width="12" height="12" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
      {copied ? copiedLabel : label}
    </button>
  );
}

export function ApiConsole({
  sections,
  searchPlaceholder,
  noResults,
  countLabel,
  copyLabel,
  copiedLabel,
}: {
  sections: ConsoleSection[];
  searchPlaceholder: string;
  noResults: string;
  /** e.g. "{count}টি endpoint" — {count} replaced client-side */
  countLabel: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!q) return sections;
    return sections
      .map((section) => ({
        ...section,
        groups: section.groups
          .map((group) => ({
            ...group,
            items: group.items.filter((e) =>
              `${e.method} ${e.path} ${e.summary}`.toLowerCase().includes(q),
            ),
          }))
          .filter((group) => group.items.length > 0),
      }))
      .filter((section) => section.groups.length > 0);
  }, [sections, q]);

  const total = filtered.reduce(
    (n, s) => n + s.groups.reduce((m, g) => m + g.items.length, 0),
    0,
  );

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-0 flex-1 basis-64">
          <span className="sr-only">{searchPlaceholder}</span>
          <svg
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-subtle"
            width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            className="min-h-[48px] w-full rounded-xl border border-border bg-card pl-10 pr-4 font-mono text-base text-text-main placeholder:font-sans placeholder:text-text-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <span className="font-mono text-xs text-text-muted" aria-live="polite">
          {countLabel.replace("{count}", String(total))}
        </span>
      </div>

      {filtered.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-dashed border-border px-5 py-8 text-center text-text-muted">
          {noResults} <code className="font-mono text-text-main">“{query}”</code>
        </p>
      ) : (
        filtered.map((section) => (
          <div key={section.id} className="mt-10">
            <h3 className="flex items-baseline gap-3 font-display text-lg font-bold text-text-main">
              <span className="font-mono text-sm font-semibold text-primary-strong" aria-hidden="true">
                {"//"}
              </span>
              {section.title}
            </h3>
            <div className="mt-4 space-y-3">
              {section.groups.map((group) => (
                <details
                  key={group.key}
                  open={q.length > 0 || undefined}
                  className="group overflow-hidden rounded-2xl border border-border bg-card transition-colors duration-fast open:border-primary/50"
                >
                  <summary className="flex min-h-[52px] cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    <span className="font-mono text-sm font-bold capitalize text-text-main">
                      {group.key.replace(/-/g, " ")}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-text-muted">
                      {countLabel.replace("{count}", String(group.items.length))}
                    </span>
                    <svg
                      className="ml-auto shrink-0 text-text-subtle transition-transform duration-base group-open:rotate-180"
                      width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </summary>
                  <ul className="divide-y divide-border border-t border-border">
                    {group.items.map((entry) => (
                      <li
                        key={`${entry.method} ${entry.path}`}
                        className="flex flex-col gap-1.5 px-4 py-3 transition-colors duration-fast hover:bg-muted/50 sm:flex-row sm:items-baseline sm:gap-3"
                      >
                        <span
                          className={`inline-flex w-[4.25rem] shrink-0 justify-center rounded-md px-2 py-0.5 font-mono text-[11px] font-bold tracking-wide ${METHOD_STYLES[entry.method] ?? "bg-muted text-text-muted"}`}
                        >
                          {entry.method}
                        </span>
                        <span className="min-w-0 flex-1">
                          <code className="break-all font-mono text-sm font-medium text-text-main">
                            {entry.path}
                          </code>
                          <span className="mt-0.5 block text-sm leading-6 text-text-muted">
                            {entry.summary}
                          </span>
                        </span>
                        <CopyButton
                          value={entry.path}
                          label={copyLabel}
                          copiedLabel={copiedLabel}
                          className="self-start sm:self-center"
                        />
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
