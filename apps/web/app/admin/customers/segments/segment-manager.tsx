"use client";

/**
 * Segment list + rule builder (CRM W4). Talks only to
 * /api/v1/admin/customers/segments* — counts shown are the API's live
 * resolutions, preview samples arrive phone-masked from the server.
 * Spend is entered in taka and converted to poisha for the rule JSON
 * (src/customers/segments.ts v1).
 */
import { useCallback, useEffect, useState } from "react";
import type {
  SegmentCondition,
  SegmentField,
  SegmentMatch,
  SegmentOp,
  SegmentPreview,
  SegmentRules,
} from "@/customers/segments";
import type { SegmentStrings } from "./strings";

interface SegmentItem {
  id: string;
  name: string;
  description: string | null;
  rules: SegmentRules | null;
  rulesValid: boolean;
  cachedCount: number | null;
  cachedAt: string | null;
  liveCount?: number;
  updatedAt: string;
}

interface ConditionRow {
  field: SegmentField;
  op: SegmentOp;
  value: string;
}

const FIELD_OPS: Record<SegmentField, SegmentOp[]> = {
  tag: ["has"],
  district: ["is"],
  totalSpendPoisha: ["gte", "lte"],
  orderCount: ["gte", "lte"],
  lastOrderWithinDays: ["lte", "gte"],
  createdWithinDays: ["lte", "gte"],
  loyaltyTier: ["is"],
  codReturnRatePercent: ["gte", "lte"],
  blocked: ["is"],
  hasEmail: ["is"],
  hasPhone: ["is"],
};

const FIELDS = Object.keys(FIELD_OPS) as SegmentField[];
const BOOLEAN_FIELDS: SegmentField[] = ["blocked", "hasEmail", "hasPhone"];
const TIERS = ["BRONZE", "SILVER", "GOLD", "PLATINUM"];

const INPUT_CLASS =
  "min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-ring";
const BUTTON_CLASS =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-main transition hover:bg-surface-2 disabled:opacity-50";
const PRIMARY_CLASS =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-primary-strong px-4 text-sm font-bold text-white transition hover:brightness-110 disabled:opacity-50";

function rowFromCondition(c: SegmentCondition): ConditionRow {
  return {
    field: c.field,
    op: c.op,
    value:
      c.field === "totalSpendPoisha" && typeof c.value === "number"
        ? String(c.value / 100)
        : String(c.value),
  };
}

export default function SegmentManager({ s }: { s: SegmentStrings }) {
  const [segments, setSegments] = useState<SegmentItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [match, setMatch] = useState<SegmentMatch>("all");
  const [rows, setRows] = useState<ConditionRow[]>([
    { field: "totalSpendPoisha", op: "gte", value: "" },
  ]);
  const [preview, setPreview] = useState<SegmentPreview | null>(null);
  // Wave L1-C: district condition value was blind free text matched
  // case-insensitively server-side — a misspelling silently matches
  // nobody. Offer the canonical districts as a datalist.
  const [districtOptions, setDistrictOptions] = useState<{ nameEn: string; nameBn: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/public/geo")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("geo"))))
      .then((json: { data?: { districts: { nameEn: string; nameBn: string }[] }[] }) => {
        if (cancelled || !Array.isArray(json.data)) return;
        setDistrictOptions(json.data.flatMap((d) => d.districts));
      })
      .catch(() => {
        // Datalist is a hint only; typing still works.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);

  const fieldLabel: Record<SegmentField, string> = {
    tag: s.fieldTag,
    district: s.fieldDistrict,
    totalSpendPoisha: s.fieldTotalSpend,
    orderCount: s.fieldOrderCount,
    lastOrderWithinDays: s.fieldLastOrder,
    createdWithinDays: s.fieldCreated,
    loyaltyTier: s.fieldLoyaltyTier,
    codReturnRatePercent: s.fieldCodReturn,
    blocked: s.fieldBlocked,
    hasEmail: s.fieldHasEmail,
    hasPhone: s.fieldHasPhone,
  };

  function opLabel(field: SegmentField, op: SegmentOp): string {
    if (field === "lastOrderWithinDays") return op === "lte" ? s.opLastOrderLte : s.opLastOrderGte;
    if (field === "createdWithinDays") return op === "lte" ? s.opCreatedLte : s.opCreatedGte;
    if (op === "has") return s.opHas;
    if (op === "is") return s.opIs;
    return op === "gte" ? s.opGte : s.opLte;
  }

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await fetch("/api/v1/admin/customers/segments");
      const json = (await res.json().catch(() => null)) as {
        data?: { segments?: SegmentItem[] };
      } | null;
      if (!res.ok || !json?.data?.segments) throw new Error("load failed");
      setSegments(json.data.segments);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openBuilder(template?: { name: string; rows: ConditionRow[] }) {
    setEditingId(null);
    setName(template?.name ?? "");
    setDescription("");
    setMatch("all");
    setRows(template?.rows ?? [{ field: "totalSpendPoisha", op: "gte", value: "" }]);
    setPreview(null);
    setError(null);
    setBuilderOpen(true);
  }

  function openEdit(segment: SegmentItem) {
    setEditingId(segment.id);
    setName(segment.name);
    setDescription(segment.description ?? "");
    setMatch(segment.rules?.match ?? "all");
    setRows(
      segment.rules && segment.rules.conditions.length > 0
        ? segment.rules.conditions.map(rowFromCondition)
        : [{ field: "totalSpendPoisha", op: "gte", value: "" }],
    );
    setPreview(null);
    setError(null);
    setBuilderOpen(true);
  }

  function buildRules(): SegmentRules | null {
    const conditions: SegmentCondition[] = [];
    for (const row of rows) {
      const raw = row.value.trim();
      if (raw === "") return null;
      if (BOOLEAN_FIELDS.includes(row.field)) {
        conditions.push({ field: row.field, op: row.op, value: raw === "true" });
      } else if (row.field === "tag" || row.field === "district" || row.field === "loyaltyTier") {
        conditions.push({ field: row.field, op: row.op, value: raw });
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) return null;
        conditions.push({
          field: row.field,
          op: row.op,
          value: row.field === "totalSpendPoisha" ? Math.round(n * 100) : n,
        });
      }
    }
    return { match, conditions };
  }

  async function runPreview() {
    const rules = buildRules();
    if (!rules) {
      setError(s.valueRequired);
      return;
    }
    setBusy("preview");
    setError(null);
    try {
      const res = await fetch("/api/v1/admin/customers/segments/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules, limit: 10, segmentId: editingId ?? undefined }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: SegmentPreview;
      } | null;
      if (!res.ok || !json?.data) throw new Error("preview failed");
      setPreview(json.data);
    } catch {
      setError(s.actionFailed);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (name.trim() === "") {
      setError(s.nameRequired);
      return;
    }
    const rules = buildRules();
    if (!rules) {
      setError(s.valueRequired);
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const res = await fetch(
        editingId
          ? `/api/v1/admin/customers/segments/${editingId}`
          : "/api/v1/admin/customers/segments",
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            description: description.trim() || null,
            rules,
          }),
        },
      );
      if (!res.ok) throw new Error("save failed");
      setBuilderOpen(false);
      setNotice(s.saved);
      await load();
    } catch {
      setError(s.actionFailed);
    } finally {
      setBusy(null);
    }
  }

  async function remove(segment: SegmentItem) {
    if (!window.confirm(s.deleteConfirm)) return;
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/customers/segments/${segment.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("delete failed");
      setNotice(s.deleted);
      await load();
    } catch {
      setError(s.actionFailed);
    }
  }

  function updateRow(index: number, patch: Partial<ConditionRow>) {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== index) return row;
        const next = { ...row, ...patch };
        if (patch.field && patch.field !== row.field) {
          next.op = FIELD_OPS[patch.field][0] as SegmentOp;
          next.value = BOOLEAN_FIELDS.includes(patch.field)
            ? "true"
            : patch.field === "loyaltyTier"
              ? "GOLD"
              : "";
        }
        return next;
      }),
    );
    setPreview(null);
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={PRIMARY_CLASS} onClick={() => openBuilder()}>
          {s.newSegment}
        </button>
        <span className="text-sm text-text-muted">{s.templates}:</span>
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() =>
            openBuilder({
              name: s.templateVip,
              rows: [{ field: "totalSpendPoisha", op: "gte", value: "20000" }],
            })
          }
        >
          {s.templateVip}
        </button>
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() =>
            openBuilder({
              name: s.templateInactive,
              rows: [
                { field: "lastOrderWithinDays", op: "gte", value: "60" },
                { field: "orderCount", op: "gte", value: "1" },
              ],
            })
          }
        >
          {s.templateInactive}
        </button>
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() =>
            openBuilder({
              name: s.templateCodRisk,
              rows: [{ field: "codReturnRatePercent", op: "gte", value: "50" }],
            })
          }
        >
          {s.templateCodRisk}
        </button>
      </div>

      {notice ? (
        <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          {notice}
        </p>
      ) : null}
      {error && !builderOpen ? (
        <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </p>
      ) : null}

      {builderOpen ? (
        <section className="mt-5 rounded-2xl border border-border bg-card p-4 shadow-card sm:p-5">
          <h2 className="text-base font-bold text-text-main">
            {editingId ? s.builderTitleEdit : s.builderTitleNew}
          </h2>
          <datalist id="segment-district-options">
            {districtOptions.map((d) => (
              <option key={d.nameEn} value={d.nameEn} label={d.nameBn} />
            ))}
          </datalist>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">{s.nameLabel}</span>
              <input
                className={INPUT_CLASS}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={s.namePlaceholder}
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-text-main">{s.descLabel}</span>
              <input
                className={INPUT_CLASS}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>

          <div className="mt-4 flex flex-wrap gap-2" role="radiogroup" aria-label="match">
            {(["all", "any"] as SegmentMatch[]).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={match === m}
                onClick={() => {
                  setMatch(m);
                  setPreview(null);
                }}
                className={
                  match === m
                    ? PRIMARY_CLASS
                    : BUTTON_CLASS
                }
              >
                {m === "all" ? s.matchAll : s.matchAny}
              </button>
            ))}
          </div>

          <ul className="mt-4 space-y-3">
            {rows.map((row, index) => (
              <li
                key={index}
                className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
              >
                <select
                  aria-label={s.fieldTag}
                  className={INPUT_CLASS}
                  value={row.field}
                  onChange={(e) => updateRow(index, { field: e.target.value as SegmentField })}
                >
                  {FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {fieldLabel[f]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="op"
                  className={INPUT_CLASS}
                  value={row.op}
                  onChange={(e) => updateRow(index, { op: e.target.value as SegmentOp })}
                >
                  {FIELD_OPS[row.field].map((op) => (
                    <option key={op} value={op}>
                      {opLabel(row.field, op)}
                    </option>
                  ))}
                </select>
                {BOOLEAN_FIELDS.includes(row.field) ? (
                  <select
                    aria-label="value"
                    className={INPUT_CLASS}
                    value={row.value || "true"}
                    onChange={(e) => updateRow(index, { value: e.target.value })}
                  >
                    <option value="true">{s.valueYes}</option>
                    <option value="false">{s.valueNo}</option>
                  </select>
                ) : row.field === "loyaltyTier" ? (
                  <select
                    aria-label="value"
                    className={INPUT_CLASS}
                    value={row.value || "GOLD"}
                    onChange={(e) => updateRow(index, { value: e.target.value })}
                  >
                    {TIERS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label="value"
                    className={INPUT_CLASS}
                    value={row.value}
                    list={row.field === "district" ? "segment-district-options" : undefined}
                    inputMode={
                      row.field === "tag" || row.field === "district" ? "text" : "decimal"
                    }
                    placeholder={s.valuePlaceholder}
                    onChange={(e) => updateRow(index, { value: e.target.value })}
                  />
                )}
                <button
                  type="button"
                  aria-label={s.removeCondition}
                  className={BUTTON_CLASS}
                  disabled={rows.length <= 1}
                  onClick={() => {
                    setRows((prev) => prev.filter((_, i) => i !== index));
                    setPreview(null);
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

          <button
            type="button"
            className={`${BUTTON_CLASS} mt-3`}
            onClick={() =>
              setRows((prev) => [...prev, { field: "tag", op: "has", value: "" }])
            }
          >
            + {s.addCondition}
          </button>

          {error ? (
            <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </p>
          ) : null}

          {preview ? (
            <div className="mt-4 rounded-xl border border-border bg-surface p-4">
              <p className="text-sm text-text-muted">
                {s.previewCount}:{" "}
                <strong className="text-lg text-text-main">{preview.count}</strong>{" "}
                {s.customersUnit}
              </p>
              <p className="mt-2 text-sm text-text-muted">{s.channelReach}</p>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-text-main">
                <li>{s.channelSms}: <strong>{preview.channelCounts.sms}</strong></li>
                <li>{s.channelEmail}: <strong>{preview.channelCounts.email}</strong></li>
                <li>{s.channelWhatsapp}: <strong>{preview.channelCounts.whatsapp}</strong></li>
                <li>{s.channelPush}: <strong>{preview.channelCounts.push}</strong></li>
              </ul>
              {preview.sample.length > 0 ? (
                <>
                  <p className="mt-3 text-sm font-semibold text-text-main">{s.sampleTitle}</p>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[320px] text-left text-sm">
                      <thead>
                        <tr className="text-text-muted">
                          <th className="py-1.5 pr-3 font-medium">{s.colName}</th>
                          <th className="py-1.5 pr-3 font-medium">{s.colPhone}</th>
                          <th className="py-1.5 font-medium">{s.colEmail}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.sample.map((sample) => (
                          <tr key={sample.id} className="border-t border-border">
                            <td className="py-1.5 pr-3 text-text-main">
                              {sample.name}
                              {sample.blocked ? (
                                <span className="ml-2 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-600 dark:bg-rose-500/10 dark:text-rose-300">
                                  {s.blockedBadge}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-1.5 pr-3 tabular-nums text-text-main">
                              {sample.phoneMasked}
                            </td>
                            <td className="py-1.5 text-text-main">
                              {sample.hasEmail ? s.hasEmailYes : s.hasEmailNo}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={BUTTON_CLASS} disabled={busy !== null} onClick={runPreview}>
              {busy === "preview" ? s.previewing : s.preview}
            </button>
            <button type="button" className={PRIMARY_CLASS} disabled={busy !== null} onClick={save}>
              {busy === "save" ? s.saving : s.save}
            </button>
            <button
              type="button"
              className={BUTTON_CLASS}
              disabled={busy !== null}
              onClick={() => setBuilderOpen(false)}
            >
              {s.cancel}
            </button>
          </div>
        </section>
      ) : null}

      <section className="mt-6">
        {segments === null && !loadError ? (
          <p className="text-sm text-text-muted">{s.loading}</p>
        ) : loadError ? (
          <div className="rounded-2xl border border-border bg-card p-5">
            <p role="alert" className="text-sm font-medium text-rose-600 dark:text-rose-300">
              {s.loadFailed}
            </p>
            <button type="button" className={`${BUTTON_CLASS} mt-3`} onClick={() => void load()}>
              {s.retry}
            </button>
          </div>
        ) : segments && segments.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center">
            <h2 className="text-base font-bold text-text-main">{s.emptyTitle}</h2>
            <p className="mt-1.5 text-sm text-text-muted">{s.emptyText}</p>
            <button type="button" className={`${PRIMARY_CLASS} mt-4`} onClick={() => openBuilder()}>
              {s.createFirst}
            </button>
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {segments?.map((segment) => (
              <li key={segment.id} className="rounded-2xl border border-border bg-card p-4 shadow-card">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-bold text-text-main">{segment.name}</h3>
                    {segment.description ? (
                      <p className="mt-0.5 text-sm text-text-muted">{segment.description}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xl font-bold tabular-nums text-text-main">
                      {segment.liveCount ?? segment.cachedCount ?? "—"}
                    </p>
                    <p className="text-xs text-text-muted">
                      {segment.liveCount !== undefined ? s.liveCount : s.cachedAt} · {s.customersUnit}
                    </p>
                  </div>
                </div>
                {!segment.rulesValid ? (
                  <p className="mt-2 text-sm font-medium text-rose-600 dark:text-rose-300">
                    {s.rulesInvalid}
                  </p>
                ) : null}
                <div className="mt-3 flex gap-2">
                  <button type="button" className={BUTTON_CLASS} onClick={() => openEdit(segment)}>
                    {s.edit}
                  </button>
                  <button type="button" className={BUTTON_CLASS} onClick={() => void remove(segment)}>
                    {s.delete}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
