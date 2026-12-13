"use client";

/**
 * EMI panel — admin order detail, payment tab (EMI W3, 2026-12-13).
 *
 * Renders data.emi (src/payments/emi/order-db.getOrderEmiView): the
 * frozen plan (bank, tenure, monthly, interest + bearer, total
 * payable, merchant cost), the honest status, and the gateway
 * evidence (emi_instalment / emi_amount / card_issuer from the
 * SSLCommerz validation record).
 *
 * HONEST COPY: "chosen" means the customer picked EMI at the
 * gateway — bank conversion completes 5–7 working days later with
 * no callback, so this panel NEVER says bank-confirmed.
 * "not_applied" (paid in full despite choosing EMI) is flagged for
 * attention: the usual causes are an EMI-ineligible card or EMI not
 * activated on the merchant's SSLCommerz account.
 * Renders nothing for non-EMI orders.
 */
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiErrorText } from "../../../../src/admin/api-error";
import { Badge } from "@/components/ui/badge";
import { formatPoisha } from "@/components/ui/money";
import {
  EMI_BEARER_COPY,
  EMI_STATUS_COPY,
  type EmiOrderView,
} from "../../../../src/payments/emi/order";
import { pick } from "../../../../src/i18n/locale";
import { useLocale } from "../../../../src/i18n/LocaleProvider";

export function EmiPanel({
  emi,
  orderId,
}: {
  emi?: EmiOrderView | null;
  orderId?: string;
}) {
  const { locale } = useLocale();
  const [reinitiating, setReinitiating] = useState(false);
  const [reinitUrl, setReinitUrl] = useState<string | null>(null);
  const [reinitError, setReinitError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  if (!emi) return null;
  const canReinitiate =
    Boolean(orderId) && (emi.status === "pending" || emi.status === "failed");
  const reinitiate = async () => {
    if (!orderId || reinitiating) return;
    setReinitiating(true);
    setReinitError(null);
    setCopied(false);
    try {
      const res = await fetch(`/api/v1/admin/orders/${orderId}/emi-reinitiate`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => null)) as {
        data?: { url?: string };
        error?: { code?: string; message?: string };
      } | null;
      if (res.ok && body?.data?.url) {
        setReinitUrl(body.data.url);
      } else {
        setReinitError(
          apiErrorText(
            body?.error,
            locale,
            pick(locale, {
              bn: "EMI পেমেন্ট আবার শুরু করা যায়নি।",
              en: "EMI payment could not be re-initiated.",
            }),
          ),
        );
      }
    } catch {
      setReinitError(
        pick(locale, {
          bn: "নেটওয়ার্ক সমস্যা — আবার চেষ্টা করুন।",
          en: "Network problem — please try again.",
        }),
      );
    } finally {
      setReinitiating(false);
    }
  };
  const statusCopy = EMI_STATUS_COPY[emi.status === "none" ? "pending" : emi.status];
  const tone =
    emi.status === "chosen"
      ? "success"
      : emi.status === "not_applied" || emi.status === "failed"
        ? "warning"
        : "neutral";
  const row = (label: string, value: string, strong = false) => (
    <div className="flex items-center justify-between gap-3">
      <span className="text-text-muted">{label}</span>
      <span className={strong ? "font-semibold" : ""}>{value}</span>
    </div>
  );
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-h3">
            {pick(locale, { bn: "EMI (কিস্তি) পরিকল্পনা", en: "EMI plan" })}
          </h2>
          <p className="mt-0.5 text-small text-text-muted">
            {pick(locale, {
              bn: "অর্ডারের সময় নির্ধারিত পরিকল্পনা — পরবর্তী সেটিংস পরিবর্তনে বদলায় না।",
              en: "Frozen at order time — later settings edits never rewrite it.",
            })}
          </p>
        </div>
        <Badge tone={tone}>{pick(locale, statusCopy)}</Badge>
      </div>

      <div className="space-y-2 text-sm">
        {row(pick(locale, { bn: "ব্যাংক", en: "Bank" }), emi.bankName)}
        {row(
          pick(locale, { bn: "মেয়াদ", en: "Tenure" }),
          pick(locale, { bn: `${emi.months} মাস`, en: `${emi.months} months` }),
        )}
        {row(
          pick(locale, { bn: "মাসিক কিস্তি", en: "Monthly instalment" }),
          formatPoisha(emi.monthlyPoisha),
          true,
        )}
        {row(
          pick(locale, { bn: "মোট সুদ", en: "Total interest" }),
          formatPoisha(emi.interestPoisha),
        )}
        {row(
          pick(locale, { bn: "সুদ বহনকারী", en: "Interest bearer" }),
          pick(locale, EMI_BEARER_COPY[emi.bearer]),
        )}
        {row(
          pick(locale, { bn: "গ্রাহকের মোট পরিশোধযোগ্য", en: "Customer total payable" }),
          formatPoisha(emi.totalPayablePoisha),
          true,
        )}
        {emi.merchantCostPoisha > 0
          ? row(
              pick(locale, { bn: "বিক্রেতার খরচ (সুদ)", en: "Merchant cost (interest)" }),
              formatPoisha(emi.merchantCostPoisha),
            )
          : null}
      </div>

      <div className="mt-4 rounded-md bg-surface-2 px-3 py-2 text-small leading-relaxed">
        <p className="font-semibold">
          {pick(locale, { bn: "গেটওয়ে প্রমাণ (SSLCommerz যাচাই)", en: "Gateway evidence (SSLCommerz validation)" })}
        </p>
        {emi.gatewayInstalment !== null || emi.cardIssuer !== null ? (
          <p className="mt-1">
            {emi.gatewayInstalment !== null
              ? pick(locale, {
                  bn: `গেটওয়েতে নির্বাচিত মেয়াদ: ${emi.gatewayInstalment} মাস। `,
                  en: `Tenure chosen at gateway: ${emi.gatewayInstalment} months. `,
                })
              : ""}
            {emi.gatewayChargePoisha !== null
              ? pick(locale, {
                  bn: `EMI চার্জ: ${formatPoisha(emi.gatewayChargePoisha)}। `,
                  en: `EMI charge: ${formatPoisha(emi.gatewayChargePoisha)}. `,
                })
              : ""}
            {emi.cardIssuer
              ? pick(locale, {
                  bn: `কার্ড ইস্যুকারী: ${emi.cardIssuer}।`,
                  en: `Card issuer: ${emi.cardIssuer}.`,
                })
              : ""}
          </p>
        ) : (
          <p className="mt-1 text-text-muted">
            {pick(locale, {
              bn: "এখনো কোনো গেটওয়ে প্রমাণ নেই — পেমেন্ট যাচাই হলে এখানে দেখা যাবে।",
              en: "No gateway evidence yet — it appears here once payment validates.",
            })}
          </p>
        )}
        {emi.status === "chosen" ? (
          <p className="mt-1 text-text-muted">
            {pick(locale, {
              bn: "ব্যাংকের EMI রূপান্তর ৫–৭ কর্মদিবসে সম্পন্ন হয়; গেটওয়ে এর নিশ্চিতকরণ পাঠায় না — তাই এটি ব্যাংক-নিশ্চিত নয়।",
              en: "Bank EMI conversion completes in 5–7 working days; the gateway sends no confirmation — this is not bank-confirmed.",
            })}
          </p>
        ) : null}
        {emi.status === "chosen" ? (
          <p className="mt-1 text-text-muted">
            {pick(locale, {
              bn: "রিফান্ড/বাতিল: অর্ডার বাতিল করলেই ব্যাংকের EMI পরিকল্পনা বাতিল হয় না। আংশিক রিফান্ড বন্ধ — পুরো রিফান্ড গেটওয়ে (SSLCommerz প্যানেল) দিয়ে কার্ডে দিতে হবে, তারপর ব্যাংক পরিকল্পনা বাতিল করবে (কয়েক কর্মদিবস, ব্যাংকের ফি/সুদ প্রযোজ্য হতে পারে)।",
              en: "Refund/cancel: cancelling the order does not cancel the bank EMI plan. Partial refunds are blocked — refund in full through the gateway (SSLCommerz panel) to the card, then the bank cancels the plan (working days; bank fees/interest may apply).",
            })}
          </p>
        ) : null}
        {emi.needsAttention ? (
          <p className="mt-1 font-semibold text-warning-solid">
            {pick(locale, {
              bn: "মনোযোগ দিন: গ্রাহক EMI বেছে নিয়েছিলেন কিন্তু পুরো টাকা পরিশোধ হয়েছে, অথবা গেটওয়ের মেয়াদ নির্বাচিত মেয়াদের সাথে মেলে না। কার্ড EMI-যোগ্য কিনা এবং মার্চেন্ট অ্যাকাউন্টে EMI চালু আছে কিনা যাচাই করুন।",
              en: "Attention: the customer chose EMI but paid in full, or the gateway tenure differs from the chosen tenure. Check card EMI eligibility and that EMI is activated on the merchant SSLCommerz account.",
            })}
          </p>
        ) : null}
      </div>

      {canReinitiate ? (
        <div className="mt-4 rounded-md bg-surface-2 px-3 py-3 text-small leading-relaxed">
          <p className="text-text-muted">
            {pick(locale, {
              bn: "গ্রাহক গেটওয়ে পেজে পেমেন্ট শেষ করেননি? পেমেন্ট লিংক দিয়ে এই অর্ডারের টাকা নেওয়া যাবে না (কিস্তির পরিকল্পনা ভেঙে যাবে) — এখান থেকে নতুন EMI গেটওয়ে লিংক তৈরি করে গ্রাহককে পাঠান।",
              en: "Customer did not finish on the gateway page? A payment link must not collect this order (it would break the instalment plan) — create a fresh EMI gateway link here and send it to the customer.",
            })}
          </p>
          <Button
            type="button"
            className="mt-2 min-h-11"
            disabled={reinitiating}
            onClick={() => void reinitiate()}
          >
            {reinitiating
              ? pick(locale, { bn: "তৈরি হচ্ছে…", en: "Creating…" })
              : pick(locale, {
                  bn: "EMI পেমেন্ট লিংক আবার তৈরি করুন",
                  en: "Re-create EMI payment link",
                })}
          </Button>
          {reinitUrl ? (
            <div className="mt-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate rounded-md bg-card px-2 py-2 text-xs" title={reinitUrl}>
                {reinitUrl}
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(reinitUrl)
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied
                  ? pick(locale, { bn: "কপি হয়েছে", en: "Copied" })
                  : pick(locale, { bn: "কপি করুন", en: "Copy" })}
              </Button>
            </div>
          ) : null}
          {reinitUrl ? (
            <p className="mt-1 font-semibold text-warning-solid">
              {pick(locale, {
                bn: "গ্রাহককে আগের গেটওয়ে লিংক ব্যবহার না করতে বলুন — দুটোতেই পেমেন্ট করলে দ্বিগুণ চার্জ হতে পারে।",
                en: "Tell the customer not to use any earlier gateway link — paying both could double-charge.",
              })}
            </p>
          ) : null}
          {reinitError ? (
            <p className="mt-2 font-semibold text-warning-solid" role="alert">
              {reinitError}
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
