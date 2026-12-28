/**
 * /account/tickets — the customer's support tickets (ADV-16b).
 *
 * Server-rendered from the SupportTicket table via src/support —
 * ONLY the signed-in customer's own tickets are ever read (the store
 * filters on customerId). Logged-out visitors are sent to /account
 * to log in first. The create form's order dropdown is built from
 * the customer's own recent orders; the server re-verifies any
 * submitted orderId against the same ownership rule.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentCustomer, listCustomerOrders } from "@/customer-auth/auth";
import { listTicketsForCustomer } from "@/support/store";
import { TICKET_STATUS_TONE } from "@/support/labels";
import type { TicketStatus } from "@/support/schema";
import { formatDisplayDateTime } from "@/lib/format-date";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS, type AccountStrings } from "../strings";
import AccountNav from "../account-nav";
import { CreateTicketForm } from "./create-ticket-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  return {
    title: s.ticketsMetaTitle,
    description: s.ticketsMetaDescription,
    robots: { index: false, follow: false },
  };
}

const TICKET_STATUS_KEY: Record<TicketStatus, keyof AccountStrings> = {
  OPEN: "ticketStatusOpen",
  PENDING: "ticketStatusPending",
  CLOSED: "ticketStatusClosed",
};

export default async function AccountTicketsPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const customer = await getCurrentCustomer();
  if (customer === null) redirect("/account");

  const [tickets, { orders }] = await Promise.all([
    listTicketsForCustomer(customer.id),
    listCustomerOrders(customer.id, 1, 20),
  ]);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10 lg:max-w-5xl">
      <h1 className="font-display text-2xl font-bold text-text-main">{s.supportTickets}</h1>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.ticketsIntroBefore}{" "}
        <a href="/kb" className="font-semibold text-primary-strong hover:underline">
          {s.ticketsKbLink}
        </a>
        {s.ticketsIntroAfter}
      </p>

      <div className="lg:flex lg:items-start lg:gap-6">
        <AccountNav />
        <div className="min-w-0 flex-1">
      <section
        className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
        aria-label={s.myTickets}
      >
        <h2 className="text-base font-bold text-text-main">{s.myTickets}</h2>
        {tickets.length === 0 ? (
          <p className="mt-3 text-sm leading-6 text-text-muted">
            {s.ticketsNone}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {tickets.map((t) => (
              <li key={t.id} className="py-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <a
                    href={`/account/tickets/${t.id}`}
                    className="text-sm font-semibold text-text-main hover:text-primary-strong hover:underline"
                  >
                    {t.subject}
                  </a>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${TICKET_STATUS_TONE[t.status]}`}
                  >
                    {s[TICKET_STATUS_KEY[t.status]]}
                  </span>
                  {t.orderNo ? (
                    <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text-muted">
                      {s.orderLabel}: {t.orderNo}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-5 text-text-muted">
                  {t.lastMessagePreview ?? ""}
                </p>
                <p className="mt-1 text-xs text-text-subtle">
                  {interpolate(s.ticketMessagesCount, {
                    count: t.messageCount,
                    date: formatDisplayDateTime(t.updatedAt, locale),
                  })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
        aria-label={s.newTicketHeading}
      >
        <h2 className="text-base font-bold text-text-main">{s.newTicketHeading}</h2>
        <p className="mt-1.5 text-xs leading-5 text-text-muted">
          {s.newTicketKbBefore}{" "}
          <a href="/kb" className="font-semibold text-primary-strong hover:underline">
            {s.newTicketKbLink}
          </a>{" "}
          {s.newTicketKbAfter}
        </p>
        <div className="mt-4">
          <CreateTicketForm orders={orders.map((o) => ({ id: o.id, orderNo: o.orderNo }))} />
        </div>
      </section>
        </div>
      </div>
    </main>
  );
}
