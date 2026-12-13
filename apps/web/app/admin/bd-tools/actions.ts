"use server";

/**
 * BD Tools — payment-link server actions (Agent 41).
 *
 * Why a server action: src/bd/payment-link.ts uses node:crypto
 * (SHA-256 token hashing, random token generation), so it can never be
 * imported by a client component. These actions are the thin server
 * bridge the /admin/bd-tools payment-link panel calls — the same
 * service + demo store the API route (app/api/v1/admin/bd/payment-links,
 * RBAC payments.view / payments.verify_manual) uses.
 *
 * SECURITY: the list view NEVER carries the full token hash — only a
 * short prefix for staff recognition. The plain token is returned
 * exactly once, from createBdPaymentLinkAction, mirroring
 * createPaymentLink()'s contract.
 *
 * Persistence: paymentLinkStore is DB-backed (payment_links table) —
 * the same store the public /pay/[token] page resolves against, so a
 * link created here really does open there. The order reference must
 * resolve to a real Order row.
 */
import {
  createPaymentLink,
  createPaymentLinkSchema,
  paymentLinkStore,
  withEffectiveStatus,
  type PaymentLinkRecord,
  type PaymentLinkStatus,
} from "@/bd/payment-link";
import { SandboxOrderNotFoundError } from "@/integrations/sandbox/db-store";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { BD_TOOLS_STRINGS } from "./strings";
import { emiCollectionBlockForOrderRef } from "@/payments/emi/order-db";

export interface PaymentLinkListItemView {
  id: string;
  orderId: string;
  amountPoisha: number;
  purpose: string;
  status: PaymentLinkStatus;
  /** First 10 hex chars of the token hash — recognition only, never the token. */
  tokenHashPrefix: string;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}

function toListItem(record: PaymentLinkRecord): PaymentLinkListItemView {
  const effective = withEffectiveStatus(record);
  return {
    id: effective.id,
    orderId: effective.orderId,
    amountPoisha: effective.amountPoisha,
    purpose: effective.purpose,
    status: effective.status,
    tokenHashPrefix: effective.tokenHash.slice(0, 10),
    createdAt: effective.createdAt,
    expiresAt: effective.expiresAt,
    paidAt: effective.paidAt,
  };
}

export type CreateBdPaymentLinkResult =
  | { ok: true; link: PaymentLinkListItemView; plainToken: string; url: string }
  | { ok: false; error: string };

export async function createBdPaymentLinkAction(input: {
  orderId: string;
  amountPoisha: number;
  purpose: string;
  ttlMinutes: number;
}): Promise<CreateBdPaymentLinkResult> {
  const s = pick(await getRequestLocale(), BD_TOOLS_STRINGS);
  const parsed = createPaymentLinkSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: s.actionInvalidInput };
  }
  // EMI W4: same collection guard as the API route — a link must not
  // collect an EMI principal outside the gateway EMI session.
  const emiBlock = await emiCollectionBlockForOrderRef(parsed.data.orderId);
  if (emiBlock) {
    return { ok: false, error: pick(await getRequestLocale(), emiBlock.copy) };
  }
  // The displayed full URL uses the configured app URL when one is set;
  // without it createPaymentLink falls back to its placeholder base
  // (the /pay/<token> path itself is what actually opens the link).
  const appBaseUrl = process.env["NEXT_PUBLIC_APP_URL"];
  const created = createPaymentLink(
    appBaseUrl ? { ...parsed.data, baseUrl: appBaseUrl } : parsed.data,
  );
  try {
    await paymentLinkStore.add(created.record);
  } catch (err) {
    if (err instanceof SandboxOrderNotFoundError) {
      return { ok: false, error: s.actionOrderNotFound };
    }
    throw err;
  }
  return {
    ok: true,
    link: toListItem(created.record),
    plainToken: created.plainToken,
    url: created.url,
  };
}

export async function listBdPaymentLinksAction(orderId: string): Promise<PaymentLinkListItemView[]> {
  const records = await paymentLinkStore.listByOrder(orderId);
  return records.map(toListItem);
}
