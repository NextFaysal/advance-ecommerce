"use client";

// Roles & permissions editor — Wave 2B (doc 36 item A5b).
// Reads GET /api/v1/admin/roles (staff.view): roles with their CURRENT
// permission keys from the RolePermission table, plus the full
// PERMISSIONS catalogue for the matrix. Saving PUTs
// /api/v1/admin/roles/<id> (staff.manage) with a mandatory reason; the
// API validates keys against the catalogue, refuses the Owner role
// outright, guards self-lockout, replaces the rows transactionally
// and audits before/after. Enforcement reads these rows at session
// validation (src/lib/auth.ts), so a save here is a real permission
// change — already-validated sessions converge within 30s (memo).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate } from "@/i18n/locale";
import { ROLE_LABEL_KEYS, STAFF_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  userCount: number;
  permissionKeys: string[];
}

type LoadState = "loading" | "error" | "ready";

function groupOf(key: string): string {
  const dot = key.indexOf(".");
  return dot > 0 ? key.slice(0, dot) : key;
}

export function RolesEditor() {
  const { locale } = useLocale();
  const t = STAFF_STRINGS[locale];
  const [state, setState] = useState<LoadState>("loading");
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [catalogue, setCatalogue] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetch("/api/v1/admin/roles");
      const json = (await res.json().catch(() => null)) as {
        data?: { roles?: RoleRow[]; catalogue?: string[] };
      } | null;
      if (!res.ok || !json?.data?.roles || !json?.data?.catalogue) {
        setState("error");
        return;
      }
      setRoles(json.data.roles);
      setCatalogue(json.data.catalogue);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const key of catalogue) {
      const g = groupOf(key);
      const list = map.get(g) ?? [];
      list.push(key);
      map.set(g, list);
    }
    return [...map.entries()];
  }, [catalogue]);

  const editingRole = roles.find((r) => r.id === editingId) ?? null;

  function startEdit(role: RoleRow) {
    setEditingId(role.id);
    setDraft(new Set(role.permissionKeys));
    setReason("");
    setMessage(null);
  }

  function toggle(key: string) {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setGroup(keys: string[], on: boolean) {
    setDraft((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }

  async function save() {
    if (editingRole === null) return;
    if (reason.trim() === "") {
      setMessage({ ok: false, text: t.roleReasonRequired });
      return;
    }
    const before = new Set(editingRole.permissionKeys);
    const added = [...draft].filter((k) => !before.has(k)).length;
    const removed = editingRole.permissionKeys.filter((k) => !draft.has(k)).length;
    const confirmed = window.confirm(
      interpolate(t.roleConfirmSave, {
        role: editingRole.name,
        added,
        removed,
        total: draft.size,
      }),
    );
    if (!confirmed) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/admin/roles/${editingRole.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permissionKeys: [...draft], reason: reason.trim() }),
      });
      const json = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setMessage({ ok: false, text: apiErrorText(json?.error, locale, t.roleSaveFailed)});
        return;
      }
      setMessage({ ok: true, text: t.roleSaveSuccess });
      setEditingId(null);
      await load();
    } catch {
      setMessage({ ok: false, text: t.roleSaveFailed });
    } finally {
      setSaving(false);
    }
  }

  if (state === "loading") {
    return (
      <Card>
        <p className="text-sm text-text-muted" role="status">
          {t.roleLoading}
        </p>
      </Card>
    );
  }
  if (state === "error") {
    return (
      <Card>
        <p className="text-sm font-medium text-danger">{t.roleLoadError}</p>
        <Button className="mt-3" variant="secondary" onClick={() => void load()}>
          {t.retry}
        </Button>
      </Card>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {roles.map((role) => {
        const isOwner = role.name === "Owner";
        const isEditing = editingId === role.id;
        const shown = (isEditing ? [...draft] : role.permissionKeys).slice(0, 6);
        const total = isEditing ? draft.size : role.permissionKeys.length;
        return (
          <Card key={role.id} className={isEditing ? "md:col-span-2 xl:col-span-3" : undefined}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">{role.name}</p>
                <p className="text-xs text-text-muted">
                  {ROLE_LABEL_KEYS[role.name] ? t[ROLE_LABEL_KEYS[role.name]] : (role.description ?? role.name)}
                </p>
                <p className="mt-0.5 text-xs text-text-muted">
                  {interpolate(t.roleUsers, { count: role.userCount })}
                </p>
              </div>
              <Badge tone="info">{interpolate(t.permCount, { count: total })}</Badge>
            </div>

            {!isEditing ? (
              <>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {shown.map((p) => (
                    <span
                      key={p}
                      className="rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-text-muted"
                    >
                      {p}
                    </span>
                  ))}
                  {total - shown.length > 0 ? (
                    <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">
                      {interpolate(t.morePerms, { count: total - shown.length })}
                    </span>
                  ) : null}
                </div>
                {isOwner ? (
                  <p className="mt-3 text-xs text-amber-800">{t.roleOwnerLocked}</p>
                ) : (
                  <Button className="mt-3" variant="secondary" onClick={() => startEdit(role)}>
                    {t.roleEdit}
                  </Button>
                )}
              </>
            ) : (
              <div className="mt-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {groups.map(([group, keys]) => (
                    <fieldset key={group} className="rounded-xl border border-border p-3">
                      <legend className="px-1 font-mono text-xs font-semibold uppercase tracking-wide">
                        {group}
                      </legend>
                      <div className="mb-2 flex gap-2">
                        <button
                          type="button"
                          className="text-xs font-medium text-brand-700 dark:text-brand-300 underline"
                          onClick={() => setGroup(keys, true)}
                        >
                          {t.roleSelectAll}
                        </button>
                        <button
                          type="button"
                          className="text-xs font-medium text-text-muted underline"
                          onClick={() => setGroup(keys, false)}
                        >
                          {t.roleClearAll}
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {keys.map((key) => (
                          <label key={key} className="flex min-h-[32px] cursor-pointer items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="h-4 w-4"
                              checked={draft.has(key)}
                              onChange={() => toggle(key)}
                            />
                            <span className="font-mono text-xs">{key}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </div>
                <label className="mt-4 block text-sm font-medium">
                  {t.roleReasonLabel}
                  <Input
                    className="mt-1"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={t.roleReasonPlaceholder}
                  />
                </label>
                {message !== null && !message.ok ? (
                  <p className="mt-2 text-sm font-medium text-danger">{message.text}</p>
                ) : null}
                <div className="mt-3 flex gap-2">
                  <Button onClick={() => void save()} loading={saving} disabled={saving}>
                    {saving ? t.roleSaving : t.roleSave}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingId(null);
                      setMessage(null);
                    }}
                    disabled={saving}
                  >
                    {t.roleEditCancel}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        );
      })}
      {message !== null && message.ok ? (
        <p className="text-sm font-medium text-success-solid md:col-span-2 xl:col-span-3" role="status">
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
