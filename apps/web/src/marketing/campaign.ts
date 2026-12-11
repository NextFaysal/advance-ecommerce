/**
 * Campaign domain types — CRM programme W5.
 *
 * The campaign actually sends now (src/marketing/bulk-send.ts is the
 * engine; audit §3 "the Campaign never sends" is closed). This file
 * keeps the display shape the admin UI consumes; CampaignView in
 * bulk-send.ts is the richer API shape. recipientCount is COMPUTED
 * from CampaignRecipient rows, never hand-typed.
 */

export type CampaignChannel = "sms" | "email" | "whatsapp" | "push";

export type CampaignStatus =
  | "draft"
  | "scheduled"
  | "sending"
  | "sent"
  | "completed"
  | "failed"
  | "cancelled";

export interface Campaign {
  id: string;
  channel: CampaignChannel;
  /** Legacy audience label ("segment:<name>", "all-consented", …). */
  segmentRef: string;
  /** Channel-scoped: WhatsApp template@language / email subject / push title. */
  templateKey: string;
  /** Exact body dispatched ({{name}}/{{store}} rendered per recipient). */
  messageText: string;
  scheduledAt: string | null;
  /** Computed from CampaignRecipient rows at read time. */
  recipientCount: number;
  queuedCount: number;
  sentCount: number;
  /** Provider delivery receipts are not joined to campaigns — stays 0. */
  deliveredCount: number;
  failedCount: number;
  skippedCount: number;
  /** Sent with failures — labelled partial in the UI, never plain "sent". */
  partial: boolean;
  /** Integer poisha estimate, null when no per-segment price is known. */
  costEstimatePoisha: number | null;
  status: CampaignStatus;
}

/** Abandoned-checkout recovery and back-in-stock alerts reuse the campaign + notification log types. */
export interface AbandonedCheckoutFollowUp {
  checkoutId: string;
  customerPhone: string;
  channel: CampaignChannel;
  attempt: number;
  status: "pending" | "sent" | "recovered" | "expired";
}
