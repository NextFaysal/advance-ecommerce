"use client";

/**
 * Affiliate share actions (Phase 6) — copy link/code + WhatsApp
 * share. The link itself is built server-side from the request's
 * own store origin (see _portal-lib storeOrigin), so what is copied
 * here is always this store's real domain.
 */
import { useState } from "react";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS } from "./_strings";

const btnClass =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-border px-4 text-sm font-medium text-text-main transition hover:bg-brand-50 dark:hover:bg-brand-500/10";

export default function AffiliateShareActions({
  locale,
  shareLink,
  code,
}: {
  locale: Locale;
  shareLink: string;
  code: string;
}) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const [copied, setCopied] = useState<"link" | "code" | null>(null);

  async function copy(kind: "link" | "code", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      // Clipboard unavailable (permissions/insecure context): the
      // link text above stays selectable for manual copy.
    }
  }

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(
    interpolate(s.shareText, { link: shareLink }),
  )}`;

  return (
    <div className="mt-4 flex flex-wrap gap-2">
      <button type="button" onClick={() => copy("link", shareLink)} className={btnClass}>
        {copied === "link" ? s.copied : s.copyLink}
      </button>
      <button type="button" onClick={() => copy("code", code)} className={btnClass}>
        {copied === "code" ? s.copied : s.copyCode}
      </button>
      <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" className={btnClass}>
        {s.whatsappShare}
      </a>
    </div>
  );
}
