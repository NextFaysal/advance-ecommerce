"use client";

/**
 * Reply form on the customer's ticket thread. POSTs to
 * /api/v1/public/account/tickets/[id]/reply — the reply moves the
 * ticket back to OPEN (reopening it if staff had closed it). On
 * success the server-rendered thread is refreshed in place.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "../strings";

interface ReplyResponse {
  error?: { message?: string };
}

export function TicketReplyForm({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/public/account/tickets/${ticketId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: body.trim() }),
      });
      const json = (await res.json().catch(() => null)) as ReplyResponse | null;
      if (!res.ok) {
        setError(json?.error?.message ?? s.ticketReplyFailed);
        return;
      }
      setBody("");
      router.refresh();
    } catch {
      setError(s.ticketNetworkError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <label className="block text-sm font-medium text-text-main" htmlFor="ticket-reply-body">
        {s.ticketReplyLabel}
      </label>
      <textarea
        id="ticket-reply-body"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        required
        minLength={1}
        maxLength={5000}
        rows={3}
        placeholder={s.ticketReplyPlaceholder}
        className="w-full rounded-xl border border-border bg-surface px-4 py-3 text-sm leading-6 text-text-main shadow-sm outline-none focus:border-brand-500"
      />
      {error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={submitting}
        className="brand-gradient h-11 rounded-xl px-5 text-sm font-bold text-white shadow-md transition hover:opacity-90 disabled:cursor-wait disabled:opacity-70"
      >
        {submitting ? s.ticketReplySending : s.ticketReplySend}
      </button>
    </form>
  );
}
