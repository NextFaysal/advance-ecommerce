/**
 * CRM programme W2 — duplicate customer merge.
 *
 * One transaction moves every Customer FK from source to target:
 * orders, addresses, carts, coupon usages, points ledger, notes
 * (CustomerNote table AND the legacy Setting-JSON doc), inbox
 * conversations, support tickets, reviews, product questions,
 * subscriptions, pre-orders, wishlist (deduped), campaign
 * recipients (deduped), call tasks, POS sales, fraud-list links,
 * newsletter links, push subscriptions, download reissues, and
 * custom-field values (fill target blanks). Referrals move with
 * self-referral rows voided (deleted) and the unique referee slot
 * kept by the target when both hold one.
 *
 * Identity rules: target phone/name win (blanks filled from source,
 * incl. email/birthDate/googleId/facebookId/referralCode and
 * passwordHash when the target has none); tags union; marketing
 * consent OR per channel with the latest timestamp; blocked OR
 * (with the fraud-list mirror synced for the target phone); store
 * credit balances sum via paired ledger transfer entries (source
 * ledger history stays on the source row). Source sessions are
 * revoked and API tokens deleted — the merged-away identity must
 * not keep signing in; the person uses the target account.
 *
 * Source is tombstoned: mergedIntoId = target, phone →
 * `merged:<id>`, deletedAt stamped, credentials/consent cleared.
 * Guards: no self-merge, no merging an anonymised/deleted row
 * (either side). Audited with both ids + moved counts.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@advance-ecommerce/validators";
import { writeAudit } from "@/lib/audit";
import { invalidateSettingCache } from "@/lib/settings";
import { customerNotesDocKey, loadLegacyCustomerNotes } from "./crm";
import { normalizeTags } from "./admin-core";

export type MergeResult =
  | { ok: true; targetId: string; sourceId: string; moved: Record<string, number> }
  | { ok: false; code: string; message: string; status: number };

const PLACEHOLDER_NAMES = new Set(["", "গ্রাহক", "Customer", "Pre-order customer"]);

export async function mergeCustomers(input: {
  sourceId: string;
  targetId: string;
  actorId: string;
  ip?: string;
  userAgent?: string;
}): Promise<MergeResult> {
  const { sourceId, targetId } = input;
  if (sourceId === targetId) {
    return { ok: false, code: "SELF_MERGE", message: "A customer cannot be merged into themselves.", status: 400 };
  }
  const [source, target] = await Promise.all([
    prisma.customer.findUnique({ where: { id: sourceId } }),
    prisma.customer.findUnique({ where: { id: targetId } }),
  ]);
  if (!source || !target) {
    return { ok: false, code: "NOT_FOUND", message: "Source or target customer not found.", status: 404 };
  }
  if (source.deletedAt !== null || target.deletedAt !== null) {
    return {
      ok: false,
      code: "ALREADY_DELETED",
      message: "An anonymised/deleted customer cannot take part in a merge.",
      status: 409,
    };
  }

  const moved: Record<string, number> = {};
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const move = async (key: string, run: () => Promise<{ count: number }>) => {
      moved[key] = (await run()).count;
    };

    // Wishlist + campaign recipients have unique keys — drop source
    // rows the target already has, then move the rest.
    const targetWishlist = await tx.wishlistItem.findMany({
      where: { customerId: targetId },
      select: { productId: true, variantId: true },
    });
    if (targetWishlist.length > 0) {
      await tx.wishlistItem.deleteMany({
        where: {
          customerId: sourceId,
          OR: targetWishlist.map((w) => ({ productId: w.productId, variantId: w.variantId })),
        },
      });
    }
    const targetCampaigns = await tx.campaignRecipient.findMany({
      where: { customerId: targetId },
      select: { campaignId: true },
    });
    if (targetCampaigns.length > 0) {
      await tx.campaignRecipient.deleteMany({
        where: { customerId: sourceId, campaignId: { in: targetCampaigns.map((c) => c.campaignId) } },
      });
    }

    // Addresses: only one default survives.
    const targetHasDefault = await tx.address.count({
      where: { customerId: targetId, isDefault: true },
    });
    if (targetHasDefault > 0) {
      await tx.address.updateMany({
        where: { customerId: sourceId, isDefault: true },
        data: { isDefault: false },
      });
    }

    await move("orders", () => tx.order.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("addresses", () => tx.address.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("carts", () => tx.cart.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("couponUsages", () => tx.couponUsage.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("pointsLedgerEntries", () => tx.pointsLedgerEntry.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("notes", () => tx.customerNote.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("inboxConversations", () => tx.inboxConversation.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("supportTickets", () => tx.supportTicket.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("reviews", () => tx.review.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("productQuestions", () => tx.productQuestion.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("subscriptions", () => tx.subscription.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("preOrders", () => tx.preOrder.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("wishlistItems", () => tx.wishlistItem.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("campaignRecipients", () => tx.campaignRecipient.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("callTasks", () => tx.callTask.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("posSales", () => tx.posSale.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("fraudListEntries", () => tx.fraudListEntry.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("newsletterSubscriptions", () => tx.newsletterSubscriber.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("pushSubscriptions", () => tx.pushSubscription.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));
    await move("downloadReissueRequests", () => tx.downloadReissueRequest.updateMany({ where: { customerId: sourceId }, data: { customerId: targetId } }));

    // Referrals: void rows that would become self-referrals; move
    // referrer side; referee slot is unique — target keeps its own.
    const selfReferrals = await tx.referral.deleteMany({
      where: {
        OR: [
          { referrerId: sourceId, refereeId: targetId },
          { referrerId: targetId, refereeId: sourceId },
        ],
      },
    });
    moved.referralsVoidedSelf = selfReferrals.count;
    const referrerMoved = await tx.referral.updateMany({
      where: { referrerId: sourceId },
      data: { referrerId: targetId },
    });
    moved.referralsAsReferrer = referrerMoved.count;
    const targetReferee = await tx.referral.findUnique({
      where: { refereeId: targetId },
      select: { id: true },
    });
    if (targetReferee) {
      const dropped = await tx.referral.deleteMany({ where: { refereeId: sourceId } });
      moved.referralsAsRefereeDropped = dropped.count;
    } else {
      const refereeMoved = await tx.referral.updateMany({
        where: { refereeId: sourceId },
        data: { refereeId: targetId },
      });
      moved.referralsAsReferee = refereeMoved.count;
    }

    // Sessions/tokens of the merged-away identity die here.
    const sessions = await tx.customerSession.deleteMany({ where: { customerId: sourceId } });
    moved.sessionsRevoked = sessions.count;
    const tokens = await tx.customerApiToken.deleteMany({ where: { customerId: sourceId } });
    moved.apiTokensDeleted = tokens.count;

    // Store credit: paired transfer entries, balances sum on target.
    const sourceCredit = source.storeCreditBalancePoisha;
    if (sourceCredit !== 0) {
      await tx.storeCreditLedgerEntry.create({
        data: {
          customerId: sourceId,
          deltaPoisha: -sourceCredit,
          balanceAfterPoisha: 0,
          reason: "Balance transferred by customer merge",
          refType: "customer_merge",
          refId: targetId,
          createdById: input.actorId,
        },
      });
      await tx.storeCreditLedgerEntry.create({
        data: {
          customerId: targetId,
          deltaPoisha: sourceCredit,
          balanceAfterPoisha: target.storeCreditBalancePoisha + sourceCredit,
          reason: "Balance received by customer merge",
          refType: "customer_merge",
          refId: sourceId,
          createdById: input.actorId,
        },
      });
      moved.storeCreditTransferredPoisha = sourceCredit;
    }

    // Legacy Setting-JSON notes: append source notes to target doc.
    const [sourceNotes, targetNotes] = await Promise.all([
      loadLegacyCustomerNotes(sourceId),
      loadLegacyCustomerNotes(targetId),
    ]);
    if (sourceNotes.length > 0) {
      const mergedNotes = [...targetNotes, ...sourceNotes]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-200);
      const key = customerNotesDocKey(targetId);
      await tx.setting.upsert({
        where: { key },
        create: {
          key,
          value: JSON.stringify({ notes: mergedNotes }),
          valueEncrypted: false,
          isPublic: false,
          category: "general",
          description: "Customer CRM notes document (JSON, Wave 2A)",
          updatedById: input.actorId,
        },
        update: { value: JSON.stringify({ notes: mergedNotes }), valueEncrypted: false, updatedById: input.actorId },
      });
      await tx.setting.deleteMany({ where: { key: customerNotesDocKey(sourceId) } });
      // CRM W3: the appended legacy notes must import into the target's
      // CustomerNote table on next read — clear both migration markers
      // (target re-imports the merged doc; source is tombstoned).
      await tx.setting.deleteMany({
        where: {
          key: {
            in: [
              `${customerNotesDocKey(targetId)}.migrated`,
              `${customerNotesDocKey(sourceId)}.migrated`,
            ],
          },
        },
      });
      moved.legacyNotes = sourceNotes.length;
    }

    // Custom-field values: fill target blanks from source.
    const cfKey = "custom_fields.values.customer";
    const cfRow = await tx.setting.findUnique({ where: { key: cfKey } });
    if (cfRow && !cfRow.valueEncrypted) {
      try {
        const doc = JSON.parse(cfRow.value) as {
          values?: Record<string, Record<string, unknown>>;
        };
        const sourceValues = doc.values?.[sourceId];
        if (sourceValues && Object.keys(sourceValues).length > 0) {
          doc.values = doc.values ?? {};
          const targetValues = { ...(doc.values[targetId] ?? {}) };
          for (const [k, v] of Object.entries(sourceValues)) {
            if (targetValues[k] === undefined || targetValues[k] === "") targetValues[k] = v;
          }
          doc.values[targetId] = targetValues;
          delete doc.values[sourceId];
          await tx.setting.update({
            where: { key: cfKey },
            data: { value: JSON.stringify(doc), updatedById: input.actorId },
          });
          moved.customFieldValues = Object.keys(sourceValues).length;
        }
      } catch {
        // Corrupt doc: leave it untouched rather than failing the merge.
      }
    }

    // Target identity: keep target, fill blanks, OR consent/blocked.
    const consentUpdatedAt =
      source.consentUpdatedAt && target.consentUpdatedAt
        ? new Date(Math.max(source.consentUpdatedAt.getTime(), target.consentUpdatedAt.getTime()))
        : source.consentUpdatedAt ?? target.consentUpdatedAt ?? now;
    const blocked = target.blocked || source.blocked;
    await tx.customer.update({
      where: { id: targetId },
      data: {
        name: PLACEHOLDER_NAMES.has(target.name.trim()) && !PLACEHOLDER_NAMES.has(source.name.trim())
          ? source.name
          : target.name,
        email: target.email ?? source.email,
        birthDate: target.birthDate ?? source.birthDate,
        googleId: target.googleId ?? source.googleId,
        facebookId: target.facebookId ?? source.facebookId,
        referralCode: target.referralCode ?? source.referralCode,
        passwordHash: target.passwordHash ?? source.passwordHash,
        tags: normalizeTags([...target.tags, ...source.tags]),
        blocked,
        blacklistReason: target.blacklistReason ?? source.blacklistReason,
        marketingConsentSms: target.marketingConsentSms || source.marketingConsentSms,
        marketingConsentEmail: target.marketingConsentEmail || source.marketingConsentEmail,
        marketingConsentWhatsapp: target.marketingConsentWhatsapp || source.marketingConsentWhatsapp,
        marketingConsentPush: target.marketingConsentPush || source.marketingConsentPush,
        consentUpdatedAt,
        consentSource: "merge",
        storeCreditBalancePoisha: target.storeCreditBalancePoisha + sourceCredit,
      },
    });

    // If the merge newly blocks the target, mirror to the fraud list
    // (same sync as the block route) so ordering is stopped too.
    if (blocked && !target.blocked) {
      const mirrorPhone = normalizeBdPhone(target.phone);
      if (mirrorPhone) {
        const existingEntry = await tx.fraudListEntry.findUnique({
          where: {
            listType_entryType_value: {
              listType: "blacklist",
              entryType: "phone",
              value: mirrorPhone,
            },
          },
          select: { id: true },
        });
        if (!existingEntry) {
          await tx.fraudListEntry.create({
            data: {
              listType: "blacklist",
              entryType: "phone",
              value: mirrorPhone,
              reason: source.blacklistReason ?? "Blocked via customer merge",
              source: "customer_block",
              customerId: targetId,
            },
          });
        }
      }
    }

    // Tombstone the source.
    await tx.customer.update({
      where: { id: sourceId },
      data: {
        phone: `merged:${sourceId}`,
        mergedIntoId: targetId,
        deletedAt: now,
        email: null,
        googleId: null,
        facebookId: null,
        referralCode: null,
        passwordHash: null,
        tags: [],
        blocked: false,
        blacklistReason: null,
        marketingConsentSms: false,
        marketingConsentEmail: false,
        marketingConsentWhatsapp: false,
        marketingConsentPush: false,
        consentSource: "merge",
        consentUpdatedAt: now,
        unsubscribeToken: null,
        storeCreditBalancePoisha: 0,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
  });

  invalidateSettingCache(customerNotesDocKey(targetId));
  invalidateSettingCache(customerNotesDocKey(sourceId));
  invalidateSettingCache("custom_fields.values.customer");

  await writeAudit({
    actorId: input.actorId,
    action: "customer.merge",
    entityType: "Customer",
    entityId: targetId,
    beforeJson: {
      sourceId,
      sourcePhone: maskPhone(source.phone),
      targetPhone: maskPhone(target.phone),
    },
    afterJson: { sourceId, targetId, moved },
    reason: "Duplicate customers merged by staff",
    ip: input.ip,
    userAgent: input.userAgent,
  });

  return { ok: true, targetId, sourceId, moved };
}
