"use client";
// Legal pages editor — Admin → Content → Legal Pages.
// Each of the five legal routes (privacy/terms/about/refund/
// shipping) is in one of three states: Template (no saved row —
// storefront shows the built-in DRAFT template), Draft (saved,
// not live), Published (merchant text live). Saves go through
// PUT /api/v1/admin/legal-pages (content.page), which upserts the
// reserved CmsPage row; revert soft-deletes it back to Template.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, intlLocale, pick } from "@/i18n/locale";
import { CONTENT_STRINGS, type ContentStrings } from "./strings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { apiErrorText } from "@/admin/api-error";
import type { LegalEditorPageState, LegalPageKey } from "@/legal/pages";

const inputCls =
  "h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-text-main shadow-xs outline-none transition focus:border-brand-500";
const textareaCls =
  "w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm leading-6 text-text-main shadow-xs outline-none transition focus:border-brand-500";

type Action = "save_draft" | "publish" | "unpublish" | "revert";

interface Fields {
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
}

function fieldsFrom(page: LegalEditorPageState): Fields {
  return {
    titleBn: page.titleBn,
    titleEn: page.titleEn,
    bodyBn: page.bodyBn,
    bodyEn: page.bodyEn,
  };
}

function statusBadge(page: LegalEditorPageState, s: ContentStrings) {
  switch (page.status) {
    case "published":
      return <Badge tone="success">{s.legalStatusPublished}</Badge>;
    case "draft":
      return <Badge tone="warning">{s.legalStatusDraft}</Badge>;
    case "scheduled":
      return <Badge tone="info">{s.legalStatusScheduled}</Badge>;
    default:
      return <Badge tone="neutral">{s.legalStatusTemplate}</Badge>;
  }
}

export default function LegalPagesEditor({ initial }: { initial: LegalEditorPageState[] }) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, CONTENT_STRINGS);
  const [pages, setPages] = useState<LegalEditorPageState[]>(initial);
  const [openKey, setOpenKey] = useState<LegalPageKey | null>(null);
  const [fields, setFields] = useState<Fields>({ titleBn: "", titleEn: "", bodyBn: "", bodyEn: "" });
  const [saving, setSaving] = useState<Action | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  function open(page: LegalEditorPageState) {
    if (openKey === page.key) {
      setOpenKey(null);
      return;
    }
    setOpenKey(page.key);
    setFields(fieldsFrom(page));
    setMessage(null);
  }

  function loadTemplate(page: LegalEditorPageState) {
    const hasText = Object.values(fields).some((v) => v.trim() !== "");
    if (hasText && !window.confirm(s.legalLoadTemplateConfirm)) return;
    setFields({
      titleBn: page.templateTitleBn,
      titleEn: page.templateTitleEn,
      bodyBn: page.templateBodyBn,
      bodyEn: page.templateBodyEn,
    });
    setMessage(null);
  }

  async function act(page: LegalEditorPageState, action: Action) {
    if (action === "publish" && !fields.bodyBn.trim() && !fields.bodyEn.trim()) {
      setMessage(s.legalNeedBody);
      return;
    }
    if (action === "revert" && !window.confirm(s.legalRevertConfirm)) return;
    if (
      action === "save_draft" &&
      page.status === "published" &&
      !window.confirm(s.legalSaveDraftPublishedConfirm)
    ) {
      return;
    }
    setSaving(action);
    setMessage(null);
    try {
      const res = await fetch("/api/v1/admin/legal-pages", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: page.key, action, ...fields }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        data?: { pages?: LegalEditorPageState[] };
        error?: { code?: string; message?: string };
      };
      if (!res.ok || !data.data?.pages) {
        setMessage(
          interpolate(s.legalFailed, { msg: apiErrorText(data.error, locale, String(res.status)) }),
        );
        return;
      }
      setPages(data.data.pages);
      const updated = data.data.pages.find((p) => p.key === page.key);
      if (updated) setFields(fieldsFrom(updated));
      setMessage(
        action === "publish"
          ? s.legalPublished
          : action === "unpublish"
            ? s.legalUnpublished
            : action === "revert"
              ? s.legalReverted
              : s.legalSavedDraft,
      );
      router.refresh();
    } catch {
      setMessage(s.legalFailedNetwork);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-display text-lg font-semibold text-text-main">{s.legalTitle}</h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-text-muted">{s.legalDesc}</p>
      </div>
      <Card className="p-0">
        <ul className="divide-y divide-border">
          {pages.map((page) => {
            const isOpen = openKey === page.key;
            const name = locale === "en" ? page.templateTitleEn : page.templateTitleBn;
            return (
              <li key={page.key} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-text-main">{name}</p>
                    <p className="text-xs text-text-muted">
                      <span className="font-mono">{page.route}</span>
                      {page.updatedAt
                        ? ` · ${interpolate(s.legalUpdated, {
                            date: new Intl.DateTimeFormat(intlLocale(locale), {
                              timeZone: "Asia/Dhaka",
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            }).format(new Date(page.updatedAt)),
                          })}`
                        : ""}
                    </p>
                  </div>
                  {statusBadge(page, s)}
                  <a
                    href={page.route}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="focus-ring inline-flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-brand-700 underline-offset-2 transition hover:underline"
                  >
                    {s.legalViewPage}
                  </a>
                  <Button
                    type="button"
                    variant="outline"
                    aria-expanded={isOpen}
                    onClick={() => open(page)}
                  >
                    {isOpen ? s.legalClose : s.legalEdit}
                  </Button>
                </div>

                {isOpen ? (
                  <div className="mt-4 space-y-4 border-t border-border pt-4">
                    <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-muted">
                      {s.legalGuidance}
                    </p>
                    <div className="grid gap-4 md:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-text-muted">
                          {s.legalTitleBn}
                        </span>
                        <input
                          value={fields.titleBn}
                          placeholder={page.templateTitleBn}
                          maxLength={200}
                          onChange={(e) => setFields({ ...fields, titleBn: e.target.value })}
                          className={inputCls}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-text-muted">
                          {s.legalTitleEn}
                        </span>
                        <input
                          value={fields.titleEn}
                          placeholder={page.templateTitleEn}
                          maxLength={200}
                          onChange={(e) => setFields({ ...fields, titleEn: e.target.value })}
                          className={inputCls}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-text-muted">
                          {s.legalBodyBn}
                        </span>
                        <textarea
                          value={fields.bodyBn}
                          rows={16}
                          maxLength={50_000}
                          onChange={(e) => setFields({ ...fields, bodyBn: e.target.value })}
                          className={textareaCls}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-text-muted">
                          {s.legalBodyEn}
                        </span>
                        <textarea
                          value={fields.bodyEn}
                          rows={16}
                          maxLength={50_000}
                          onChange={(e) => setFields({ ...fields, bodyEn: e.target.value })}
                          className={textareaCls}
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={saving !== null}
                        onClick={() => loadTemplate(page)}
                      >
                        {s.legalLoadTemplate}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={saving !== null}
                        loading={saving === "save_draft"}
                        onClick={() => act(page, "save_draft")}
                      >
                        {saving === "save_draft" ? s.legalSaving : s.legalSaveDraft}
                      </Button>
                      <Button
                        type="button"
                        disabled={saving !== null}
                        loading={saving === "publish"}
                        onClick={() => act(page, "publish")}
                      >
                        {saving === "publish" ? s.legalSaving : s.legalPublish}
                      </Button>
                      {page.status === "published" || page.status === "scheduled" ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={saving !== null}
                          loading={saving === "unpublish"}
                          onClick={() => act(page, "unpublish")}
                        >
                          {s.legalUnpublish}
                        </Button>
                      ) : null}
                      {page.status !== "template" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          className="text-danger"
                          disabled={saving !== null}
                          loading={saving === "revert"}
                          onClick={() => act(page, "revert")}
                        >
                          {s.legalRevert}
                        </Button>
                      ) : null}
                    </div>
                    {message ? (
                      <p className="text-sm text-text-muted" role="status">
                        {message}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
