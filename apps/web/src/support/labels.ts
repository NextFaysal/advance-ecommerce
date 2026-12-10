/**
 * Support ticket status presentation (ADV-16b) — pure data, safe for
 * server and client components. OPEN means the ball is with staff,
 * PENDING means staff answered last, CLOSED is resolved/closed.
 *
 * Language wave L6: the label maps carry BOTH locales and the date
 * formatter takes the caller's locale — this module no longer pins
 * Bangla at the source. Consumers pick with the resolver helpers
 * (or index the maps with their active locale).
 */
import type { TicketStatus } from "./schema";
import type { TicketSlaState } from "./sla";
import type { Locale } from "../i18n/locale";
import { formatDisplayDateTime } from "../lib/format-date";

export const TICKET_STATUS_LABEL: Record<TicketStatus, Record<Locale, string>> = {
  OPEN: { bn: "খোলা — স্টাফের উত্তরের অপেক্ষায়", en: "Open — awaiting staff reply" },
  PENDING: { bn: "স্টাফ উত্তর দিয়েছেন", en: "Staff replied" },
  CLOSED: { bn: "বন্ধ", en: "Closed" },
};

export function ticketStatusLabel(status: TicketStatus, locale: Locale): string {
  return TICKET_STATUS_LABEL[status][locale];
}

export const TICKET_STATUS_TONE: Record<TicketStatus, string> = {
  OPEN: "bg-amber-50 text-amber-700",
  PENDING: "bg-sky-50 text-sky-700",
  CLOSED: "bg-surface-2 text-text-muted",
};

/**
 * SLA state presentation (ADV-16 remainder). States are computed at
 * read time in src/support/sla.ts — OK within target, AT_RISK in the
 * last quarter of a pending window, BREACHED past a deadline (or a
 * first response / close that landed after it).
 */
export const TICKET_SLA_LABEL: Record<TicketSlaState, Record<Locale, string>> = {
  OK: { bn: "SLA ঠিক আছে", en: "SLA on track" },
  AT_RISK: { bn: "SLA ঝুঁকিতে", en: "SLA at risk" },
  BREACHED: { bn: "SLA ভেঙেছে", en: "SLA breached" },
};

export function ticketSlaLabel(state: TicketSlaState, locale: Locale): string {
  return TICKET_SLA_LABEL[state][locale];
}

export function formatTicketDate(iso: string, locale: Locale = "bn"): string {
  return formatDisplayDateTime(iso, locale);
}
