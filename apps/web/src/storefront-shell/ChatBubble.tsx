"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { displayStoreName } from "@/identity/types";
import { interpolate, pick } from "@/i18n/locale";
import { SHELL_STRINGS } from "./strings";

interface ChatBubbleProps {
  storeName?: string;
  supportPhone?: string;
  /** Dedicated WhatsApp number (general.whatsapp_number); the
   *  support phone is the fallback when unset. */
  whatsappNumber?: string;
  logoUrl?: string;
}

export function ChatBubble({
  storeName: storeNameProp,
  supportPhone,
  whatsappNumber,
  logoUrl,
}: ChatBubbleProps) {
  const [isOpen, setIsOpen] = useState(false);
  // Stand down while a drawer/sheet/modal is open: every platform
  // overlay (mobile menu, cart drawer, search sheet, modal) locks
  // body scroll for its whole lifetime, so observing that style is
  // the shared signal (same pattern as the Bazaar floating cart
  // tab). Without this the bubble floated sharp above dimmed
  // drawer/search backdrops.
  const [overlayOpen, setOverlayOpen] = useState(false);
  useEffect(() => {
    const sync = () => {
      const locked = document.body.style.overflow === "hidden";
      setOverlayOpen(locked);
      if (locked) setIsOpen(false);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  // Doc 30: shared words come from COMMON_STRINGS via useLocale().t;
  // chat-specific copy from the shell slice dictionary.
  const { locale, t } = useLocale();
  // Merchant identity: configured store name, else the neutral
  // localized fallback — never the platform name.
  const storeName = storeNameProp?.trim() || displayStoreName("", locale);
  const s = pick(locale, SHELL_STRINGS);

  const effectiveWhatsapp = whatsappNumber?.trim() || supportPhone;
  // If neither a WhatsApp number nor a support phone is configured,
  // keep it minimal or hide.
  if (!effectiveWhatsapp || overlayOpen) return null;

  // wa.me needs the full international number: a local BD number
  // entered as 01XXXXXXXXX gains the 880 country code.
  const digits = effectiveWhatsapp.replace(/\D/g, "");
  const cleanPhone = digits.startsWith("0") ? `880${digits.slice(1)}` : digits;
  const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(
    interpolate(s.chatWhatsappGreeting, { storeName })
  )}`;

  return (
    <div className="fixed bottom-24 right-4 z-40 lg:bottom-6 lg:right-6 font-sans">
      {/* Expanded Chat Card */}
      {isOpen && (
        <div className="mb-3 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border/80 bg-card shadow-2xl transition-all duration-200 animate-in fade-in slide-in-from-bottom-4">
          {/* Header */}
          <div className="bg-primary-strong p-4 text-primary-foreground">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt={storeName}
                    className="h-7 w-7 rounded-full bg-white/20 object-contain p-0.5"
                  />
                ) : (
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20 text-xs font-bold">
                    {storeName.charAt(0)}
                  </div>
                )}
                <div>
                  <h3 className="text-sm font-semibold leading-none">{storeName}</h3>
                  <p className="mt-1 text-[11px] font-medium text-white">{s.chatSupportTeam}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="rounded-full p-1 text-white/80 hover:bg-white/10 hover:text-white transition"
                aria-label={t.close}
              >
                ✕
              </button>
            </div>
            <p className="mt-2.5 text-xs text-white/95 leading-relaxed">
              {s.chatWelcome}
            </p>
          </div>

          {/* Action options */}
          <div className="p-3.5 space-y-2 bg-surface">
            {/* WhatsApp */}
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-50/80 p-2.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition shadow-xs"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500 text-white font-bold text-sm shadow-xs">
                💬
              </span>
              <div>
                <div className="text-emerald-950 font-bold">{s.chatWhatsappCta}</div>
                <div className="text-[11px] text-emerald-700 font-normal">{s.chatWhatsappHint}</div>
              </div>
            </a>

            {/* Direct Call (support phone only — the WhatsApp
                number above may be a different line) */}
            {supportPhone ? (
            <a
              href={`tel:${supportPhone}`}
              className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5 text-xs font-semibold text-text-main hover:bg-surface-2 transition shadow-xs"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary-strong font-bold text-sm">
                📞
              </span>
              <div>
                <div className="font-bold">{s.chatCallCta}</div>
                <div className="text-[11px] text-text-muted font-normal">{supportPhone}</div>
              </div>
            </a>
            ) : null}

            {/* Track Order Shortcut */}
            <a
              href="/track"
              className="flex items-center justify-between rounded-xl border border-border/70 bg-card px-3 py-2 text-xs font-medium text-text-muted hover:text-primary-strong hover:border-primary/60 transition"
            >
              <span>🚚 {t.trackOrder}</span>
              <span className="text-[11px]">{s.chatOpenLink}</span>
            </a>
          </div>
        </div>
      )}

      {/* Floating Trigger Button */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="group relative flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-white shadow-xl hover:bg-emerald-600 hover:scale-105 active:scale-95 transition-all duration-200"
        aria-label={isOpen ? s.chatCloseAria : s.chatOpenAria}
        aria-expanded={isOpen}
        title={isOpen ? s.chatCloseAria : s.chatOpenAria}
      >
        <span className="absolute -top-0.5 -right-0.5 flex h-3.5 w-3.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-75" />
          <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-400 border-2 border-white" />
        </span>
        {isOpen ? (
          <span className="text-xl font-bold">✕</span>
        ) : (
          <span className="text-2xl">💬</span>
        )}
      </button>
    </div>
  );
}
