/**
 * F-commerce order bot v1 — doc 22 ADV-6 part 3.
 *
 * WHAT THIS IS: a parser-and-rules assistant over the EXISTING inbox
 * machinery. Given a conversation, it runs the same pieces the staff
 * conversion flow uses — phone extraction (extractPhoneFromMessages),
 * the Bangla address parser (src/bd parseAddress) and buildOrderDraft()
 * — and produces a BotDraft: the parsed phone / address / items, the
 * parser's confidence, and an explicit list of what is still missing.
 * A staff member confirms a good draft with one tap and the order is
 * created through the SAME shared service as the manual inbox
 * conversion (createManualOrder, source "inbox-bot").
 *
 * WHAT THIS IS NOT: there is NO LLM anywhere in v1 (doc 22 is explicit:
 * bot v1 = parser + rules, honestly labelled). Nothing is sent to the
 * customer from here, and the bot NEVER creates an order on its own —
 * confirm is always a staff action behind RBAC.
 *
 * PERSISTENCE: none, deliberately. Order drafts are pure logic in this
 * codebase (the sibling draft route reports meta.persistence
 * "none-pure-logic"); a BotDraft is COMPUTED ON READ from the stored
 * conversation + messages, so it can never go stale against the thread.
 * The only state kept here is a process-local dismissal marker (per
 * conversation thread fingerprint) so a dismissed draft stays dismissed
 * until a NEW message arrives — labelled in-memory wherever surfaced.
 *
 * ITEM EXTRACTION (W5): card refs (productRefId / PRODUCT_CARD) stay
 * the high-confidence source (confidence 1). On top, product NAMES
 * mentioned in inbound chat text are matched against the live catalog
 * (ACTIVE products, bn/en fuzzy token match — matchBotCatalogItems)
 * at deliberately LOWER confidence (<= 0.75), priced from the catalog.
 * A name-matched item therefore never one-tap confirms: the draft is
 * surfaced for staff to verify in the conversion panel. Staff-confirm
 * remains the only path to an order, unchanged.
 *
 * GATING (both evaluated server-side, in this order):
 *   1. feature flag `module.f_commerce` (the inbox module itself), and
 *   2. Settings key `f_commerce.bot_enabled` === "true" (default OFF —
 *      registered in src/lib/settings.ts SETTING_DEFAULTS).
 * When either is off the bot does nothing and the API routes answer
 * 403 (FEATURE_LOCKED / BOT_DISABLED) — never a silent empty success.
 */
import { foldBanglaDigits, parseAddress } from "../bd/address-parser";
import { maskPhone, type BdAddress } from "../checkout/validation";
import { getSetting } from "../lib/settings";
import {
  createManualOrder,
  type ManualCreateInput,
  type ManualCreateResult,
  type ManualOrderActor,
  type ManualCreatePricing,
} from "../orders/manual-create";
import { getVariantSnapshots } from "../orders/repository";
import {
  buildOrderDraft,
  extractPhoneFromMessages,
  type OrderDraft,
} from "./conversion";
import { demoInboxFlags, isInboxEnabled } from "./flags";
import { getConversationDb } from "./store";
import type { Conversation, InboxMessage } from "./types";

/** Settings key for the bot sub-toggle (default "false"). */
export const BOT_SETTING_KEY = "f_commerce.bot_enabled";
/** Engine label surfaced in API meta + order notes — v1 is rules only. */
export const BOT_ENGINE = "parser-rules-v1";
/**
 * Minimum address-parser confidence for a one-tap confirm. Mirrors the
 * threshold buildOrderDraft itself uses for needsStaffConfirmation
 * (confidence < 0.8 = staff must look). Below it, confirm is REJECTED
 * and the draft stays editable in the existing conversion panel.
 */
export const BOT_MIN_CONFIRM_CONFIDENCE = 0.8;

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type BotItemSource = "card" | "name_match";

export interface BotDraftItem {
  variantId: string;
  quantity: number;
  /** "card" = productRefId/PRODUCT_CARD ref; "name_match" = W5 catalog
   *  name match from chat text. Absent on pre-W5 shapes = card. */
  source?: BotItemSource;
  /** 1 for card refs; <= BOT_NAME_MATCH_MAX_CONFIDENCE for name matches. */
  confidence?: number;
  /** Catalog unit price (poisha) at match time — informational; the
   *  confirm path always re-prices from the catalog. */
  unitPricePoisha?: number;
  /** Catalog title the name match hit, for staff verification. */
  productTitle?: string;
}

/** One catalog candidate for name matching (cheapest active variant). */
export interface BotCatalogCandidate {
  variantId: string;
  titleBn: string;
  titleEn: string;
  unitPricePoisha: number;
}

/** Name matches are capped below the one-tap confirm threshold. */
export const BOT_NAME_MATCH_MAX_CONFIDENCE = 0.75;

export interface BotDraft {
  /** Always BOT_ENGINE — the draft is parser output, never an LLM guess. */
  engine: string;
  /** A draft is NOT an order. */
  isOrder: false;
  conversationId: string;
  channel: Conversation["channel"];
  customerName: string;
  /** Normalized +8801XXXXXXXXX when captured, else null. Staff-gated
   *  surfaces only — display via phoneMasked. */
  phone: string | null;
  phoneMasked: string | null;
  /** The inbound free text the address parser ran over. */
  addressText: string;
  /** Best-effort parsed address; fields the parser missed are absent. */
  address: Partial<BdAddress>;
  /** Address parser confidence 0–1 — surfaced, never hidden. */
  addressConfidence: number;
  items: BotDraftItem[];
  /** Lowest item confidence (1 = all card refs, 0 = no items). */
  itemConfidence: number;
  /** True when any item came from a catalog name match (W5) — staff
   *  must verify the product before ordering; one-tap is blocked. */
  itemsNeedStaffReview: boolean;
  /**
   * Machine-readable gaps, e.g. "phone", "items", "address.district".
   * Empty means every required piece was found in the thread.
   */
  missingFields: string[];
  /** buildOrderDraft()'s errors when it could not assemble a valid draft. */
  errors: string[];
  /** A fully valid draft could be assembled (buildOrderDraft ok). */
  ready: boolean;
  /** ready AND address + item confidence >= BOT_MIN_CONFIRM_CONFIDENCE. */
  confirmable: boolean;
  /** The assembled draft when ready, else null. */
  draft: OrderDraft | null;
  /** Thread state this draft was computed from; a new message changes it. */
  threadFingerprint: string;
  generatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Dependencies (injectable for tests; defaults are the real wiring)   */
/* ------------------------------------------------------------------ */

export interface BotDeps {
  loadConversation(
    conversationId: string,
  ): Promise<{ conversation: Conversation; messages: InboxMessage[] } | null>;
  isModuleEnabled(): boolean;
  isBotEnabled(): Promise<boolean>;
  /** Catalog unit price (poisha) for a variant, null when unknown. */
  variantPrice(variantId: string): Promise<number | null>;
  /**
   * W5: catalog candidates whose bn/en title shares a token with the
   * inbound chat text. Optional so pre-W5 dep objects keep compiling;
   * absent = name matching off (card refs only, old behaviour).
   */
  searchCatalogByName?(text: string): Promise<BotCatalogCandidate[]>;
  createOrder(
    input: ManualCreateInput,
    actor: ManualOrderActor,
  ): Promise<ManualCreateResult>;
}

export const defaultBotDeps: BotDeps = {
  loadConversation: (id) => getConversationDb(id),
  isModuleEnabled: () => isInboxEnabled(demoInboxFlags),
  isBotEnabled: async () => (await getSetting(BOT_SETTING_KEY)) === "true",
  variantPrice: async (variantId) => {
    const snapshots = await getVariantSnapshots([variantId]);
    return snapshots.get(variantId)?.unitPricePoisha ?? null;
  },
  searchCatalogByName: async (text) => {
    // Title-token recall straight from Postgres (source of truth;
    // ACTIVE only). The pure matcher does the fuzzy scoring — this
    // only narrows to products sharing a significant chat token.
    // Cheapest active variant per product; price is catalog truth.
    const tokens = [...new Set(tokenizeBotText(text))].slice(0, 8);
    if (tokens.length === 0) return [];
    const { prisma } = await import("@advance-ecommerce/db");
    const products = await prisma.product.findMany({
      where: {
        status: "ACTIVE",
        OR: tokens.flatMap((token) => [
          { titleBn: { contains: token } },
          { titleEn: { contains: token, mode: "insensitive" as const } },
        ]),
      },
      select: {
        titleBn: true,
        titleEn: true,
        variants: {
          where: { isActive: true, deletedAt: null },
          orderBy: { pricePoisha: "asc" },
          take: 1,
          select: { id: true, pricePoisha: true },
        },
      },
      take: 60,
    });
    return products.flatMap((p) =>
      p.variants[0]
        ? [
            {
              variantId: p.variants[0].id,
              titleBn: p.titleBn,
              titleEn: p.titleEn,
              unitPricePoisha: p.variants[0].pricePoisha,
            },
          ]
        : [],
    );
  },
  createOrder: (input, actor) => createManualOrder(input, actor),
};

/* ------------------------------------------------------------------ */
/* Gating                                                              */
/* ------------------------------------------------------------------ */

export type BotGate =
  | { ok: true }
  | { ok: false; code: "FEATURE_LOCKED" | "BOT_DISABLED"; message: string };

export async function botGate(deps: BotDeps = defaultBotDeps): Promise<BotGate> {
  if (!deps.isModuleEnabled()) {
    return {
      ok: false,
      code: "FEATURE_LOCKED",
      message:
        "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।",
    };
  }
  if (!(await deps.isBotEnabled())) {
    return {
      ok: false,
      code: "BOT_DISABLED",
      message:
        "The order bot is OFF (Settings f_commerce.bot_enabled). / অর্ডার বট বন্ধ আছে (Settings f_commerce.bot_enabled)।",
    };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Extraction helpers (pure)                                           */
/* ------------------------------------------------------------------ */

/**
 * Quantity mentioned anywhere in the inbound text: "২টা", "2 pcs",
 * "x3", "2 ta". Bangla digits are folded first (the address parser's
 * own helper). Null when the customer never stated a quantity.
 */
export function extractQuantityFromMessages(
  messages: readonly InboxMessage[],
): number | null {
  for (const m of messages) {
    if (m.direction !== "INBOUND" || !m.text) continue;
    const text = foldBanglaDigits(m.text);
    const hit =
      text.match(/(\d+)\s*(?:টা|টি|পিস|পিছ|pcs?|pieces?)/i) ??
      text.match(/(?:x|×)\s*(\d+)/i) ??
      text.match(/(\d+)\s*(?:ta|ti)\b/i);
    if (hit) {
      const qty = Number.parseInt(hit[1], 10);
      if (Number.isFinite(qty) && qty > 0) return qty;
    }
  }
  return null;
}

/**
 * Items the conversation is about: the variant the conversation
 * started from (productRefId) plus every PRODUCT_CARD ref in the
 * thread, de-duplicated, each with the stated quantity (default 1).
 */
export function extractBotItems(
  conversation: Conversation,
  messages: readonly InboxMessage[],
): BotDraftItem[] {
  const ids: string[] = [];
  const push = (id?: string) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  push(conversation.productRefId);
  for (const m of messages) {
    if (m.kind === "PRODUCT_CARD") push(m.refId);
  }
  const quantity = extractQuantityFromMessages(messages) ?? 1;
  return ids.map((variantId) => ({
    variantId,
    quantity,
    source: "card" as const,
    confidence: 1,
  }));
}

/* ------------------------------------------------------------------ */
/* W5: product-name matching from chat text (pure matcher)             */
/* ------------------------------------------------------------------ */

/** Chat filler that must never count as a product-name token. */
const BOT_STOPWORDS = new Set([
  // English / Banglish
  "the", "and", "for", "price", "dam", "koto", "chai", "ami", "order",
  "delivery", "charge", "please", "want", "buy", "this", "that", "with",
  "ache", "ase", "hobe", "nibo", "nite", "lagbe", "din", "den", "vai",
  "apu", "taka", "tk", "cod", "cash", "home", "address", "phone",
  // Bangla
  "দাম", "কত", "চাই", "আমি", "অর্ডার", "ডেলিভারি", "চার্জ", "টাকা",
  "আছে", "হবে", "নিব", "নিতে", "লাগবে", "দিন", "ভাই", "আপু", "এই",
  "ওই", "টা", "টি", "করে", "করতে", "পারি", "জানতে", "বলুন", "ঠিকানা",
]);

/** Significant tokens of a chat/title string (bn + en, digits folded). */
export function tokenizeBotText(text: string): string[] {
  return foldBanglaDigits(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !BOT_STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function levenshteinAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Fuzzy token equality: exact, prefix either way (Bangla suffixes —
 * "ঘড়িটা" vs "ঘড়ি"; English plurals), or one edit apart for longer
 * Latin tokens ("wacth" vs "watch"). Short tokens must match exactly
 * so "cap" never matches "cup" by fuzz.
 */
function botTokenMatches(chatToken: string, titleToken: string): boolean {
  if (chatToken === titleToken) return true;
  const [shorter, longer] =
    chatToken.length <= titleToken.length
      ? [chatToken, titleToken]
      : [titleToken, chatToken];
  if (shorter.length >= 3 && longer.startsWith(shorter)) return true;
  if (shorter.length >= 5 && /^[a-z]+$/.test(shorter) && /^[a-z]+$/.test(longer)) {
    return levenshteinAtMostOne(chatToken, titleToken);
  }
  return false;
}

/**
 * Match catalog candidates against inbound chat text. Score = share of
 * the product title's significant tokens (best of titleBn/titleEn)
 * found in the chat; a candidate needs score >= 0.5 (a lone generic
 * token of a long title is not a match). Confidence is scaled into
 * [0.45, BOT_NAME_MATCH_MAX_CONFIDENCE] — always below card refs (1)
 * and below the one-tap threshold, so staff verify before ordering.
 * At most 3 items, best score first. Pure: candidates are injected.
 */
export function matchBotCatalogItems(
  text: string,
  candidates: readonly BotCatalogCandidate[],
  quantity = 1,
): BotDraftItem[] {
  const chatTokens = [...new Set(tokenizeBotText(text))];
  if (chatTokens.length === 0) return [];
  const scored: { item: BotDraftItem; score: number }[] = [];
  const seenVariants = new Set<string>();
  for (const candidate of candidates) {
    if (seenVariants.has(candidate.variantId)) continue;
    let bestScore = 0;
    let bestTitle = "";
    for (const title of [candidate.titleBn, candidate.titleEn]) {
      const titleTokens = [...new Set(tokenizeBotText(title))];
      if (titleTokens.length === 0) continue;
      const matched = titleTokens.filter((tt) =>
        chatTokens.some((ct) => botTokenMatches(ct, tt)),
      ).length;
      const score = matched / titleTokens.length;
      if (score > bestScore) {
        bestScore = score;
        bestTitle = title;
      }
    }
    if (bestScore < 0.5) continue;
    seenVariants.add(candidate.variantId);
    scored.push({
      score: bestScore,
      item: {
        variantId: candidate.variantId,
        quantity,
        source: "name_match",
        confidence: Math.min(
          BOT_NAME_MATCH_MAX_CONFIDENCE,
          0.45 + 0.3 * bestScore,
        ),
        unitPricePoisha: candidate.unitPricePoisha,
        productTitle: bestTitle,
      },
    });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((s) => s.item);
}

/**
 * Card items + name-matched items, de-duplicated by variant (a card
 * ref for the same variant wins — it is the surer signal). Async only
 * because of the catalog lookup; a lookup failure degrades to the
 * pre-W5 card-only behaviour rather than breaking the draft.
 */
export async function extractBotItemsWithCatalog(
  conversation: Conversation,
  messages: readonly InboxMessage[],
  deps: BotDeps = defaultBotDeps,
): Promise<BotDraftItem[]> {
  const cardItems = extractBotItems(conversation, messages);
  if (!deps.searchCatalogByName) return cardItems;
  const inboundText = messages
    .filter((m) => m.direction === "INBOUND" && m.text)
    .map((m) => m.text as string)
    .join("\n");
  if (!inboundText.trim()) return cardItems;
  let candidates: BotCatalogCandidate[];
  try {
    candidates = await deps.searchCatalogByName(inboundText);
  } catch {
    return cardItems;
  }
  const quantity = extractQuantityFromMessages(messages) ?? 1;
  const cardIds = new Set(cardItems.map((i) => i.variantId));
  const nameItems = matchBotCatalogItems(inboundText, candidates, quantity).filter(
    (i) => !cardIds.has(i.variantId),
  );
  return [...cardItems, ...nameItems];
}

function threadFingerprint(
  conversation: Conversation,
  messages: readonly InboxMessage[],
): string {
  return `${conversation.lastMessageAt}:${messages.length}`;
}

/* ------------------------------------------------------------------ */
/* Draft analysis (pure)                                               */
/* ------------------------------------------------------------------ */

/**
 * Compute the bot draft for a loaded conversation. Pure: same thread
 * in, same draft out (generatedAt aside). Runs buildOrderDraft() with
 * exactly the inputs the staff draft route would use — conversation
 * phone first, then thread extraction; the conversation's display
 * name as the customer name — so bot and staff paths can never drift.
 */
export function analyzeBotDraft(
  conversation: Conversation,
  messages: readonly InboxMessage[],
  opts?: { items?: BotDraftItem[] },
): BotDraft {
  const phone =
    conversation.customerPhone ?? extractPhoneFromMessages(messages);
  const addressText = messages
    .filter((m) => m.direction === "INBOUND" && m.text)
    .map((m) => m.text as string)
    .join("\n");
  const parsed = parseAddress(addressText);
  const address: Partial<BdAddress> = {
    division: parsed.division ?? undefined,
    district: parsed.district ?? undefined,
    upazila: parsed.upazila ?? parsed.area ?? undefined,
    addressLine: parsed.addressLine ? parsed.addressLine : undefined,
  };
  // Default = pre-W5 card-only extraction (pure, unchanged). Callers
  // that ran the catalog name match pass its merged items in.
  const items = opts?.items ?? extractBotItems(conversation, messages);
  const itemConfidence =
    items.length === 0
      ? 0
      : Math.min(...items.map((i) => i.confidence ?? 1));
  const itemsNeedStaffReview = items.some((i) => i.source === "name_match");

  const missingFields: string[] = [];
  if (!phone) missingFields.push("phone");
  if (items.length === 0) missingFields.push("items");
  if (!parsed.division) missingFields.push("address.division");
  if (!parsed.district) missingFields.push("address.district");
  if (!parsed.upazila && !parsed.area) missingFields.push("address.upazila");
  if (!parsed.addressLine || parsed.addressLine.trim().length < 5) {
    missingFields.push("address.addressLine");
  }
  if (conversation.customerDisplayName.trim().length < 2) {
    missingFields.push("customerName");
  }

  const result = buildOrderDraft({
    conversation,
    customerName: conversation.customerDisplayName,
    phoneRaw: phone ?? "",
    addressText,
    items,
  });

  return {
    engine: BOT_ENGINE,
    isOrder: false,
    conversationId: conversation.id,
    channel: conversation.channel,
    customerName: conversation.customerDisplayName.trim(),
    phone,
    phoneMasked: phone ? maskPhone(phone) : null,
    addressText,
    address,
    addressConfidence: parsed.confidence,
    items,
    itemConfidence,
    itemsNeedStaffReview,
    missingFields,
    errors: result.ok ? [] : result.errors,
    ready: result.ok,
    // One-tap needs BOTH a confident address parse AND sure items:
    // a W5 name-matched product (confidence <= 0.75) always goes
    // through staff verification in the conversion panel instead.
    confirmable:
      result.ok &&
      parsed.confidence >= BOT_MIN_CONFIRM_CONFIDENCE &&
      itemConfidence >= BOT_MIN_CONFIRM_CONFIDENCE,
    draft: result.ok ? result.draft : null,
    threadFingerprint: threadFingerprint(conversation, messages),
    generatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Dismissal (process-local, per thread fingerprint)                   */
/* ------------------------------------------------------------------ */

const dismissedThreads = new Map<string, string>();

/** True when staff dismissed the draft for the thread's CURRENT state. */
export function isBotDraftDismissed(draft: BotDraft): boolean {
  return dismissedThreads.get(draft.conversationId) === draft.threadFingerprint;
}

/**
 * Dismiss the conversation's current draft. A later inbound message
 * changes the thread fingerprint and the draft reappears — a dismissal
 * never swallows a customer's new information.
 */
export async function dismissBotDraft(
  conversationId: string,
  deps: BotDeps = defaultBotDeps,
): Promise<boolean> {
  const found = await deps.loadConversation(conversationId);
  if (!found) return false;
  dismissedThreads.set(
    conversationId,
    threadFingerprint(found.conversation, found.messages),
  );
  return true;
}

/* ------------------------------------------------------------------ */
/* Trigger seam + confirm                                              */
/* ------------------------------------------------------------------ */

export type BotDraftOutcome =
  | { status: "disabled"; code: "FEATURE_LOCKED" | "BOT_DISABLED"; message: string }
  | { status: "not_found" }
  | { status: "dismissed"; conversationId: string }
  | { status: "created"; draft: BotDraft };

/**
 * TRIGGER SEAM for channel ingestion (ADV-6 part 1): call after a new
 * inbound message has been ingested —
 *   await maybeCreateBotDraft(conversationId)
 * It is safe to call unconditionally: with the module flag or the bot
 * setting OFF it returns { status: "disabled" } and touches nothing.
 * "Created" means COMPUTED (drafts are not persisted — see header);
 * the returned draft is the value to surface/log. `force: true`
 * (staff regenerate) clears any dismissal first.
 */
export async function maybeCreateBotDraft(
  conversationId: string,
  deps: BotDeps = defaultBotDeps,
  opts?: { force?: boolean },
): Promise<BotDraftOutcome> {
  const gate = await botGate(deps);
  if (!gate.ok) return { status: "disabled", code: gate.code, message: gate.message };
  const found = await deps.loadConversation(conversationId);
  if (!found) return { status: "not_found" };
  if (opts?.force) dismissedThreads.delete(conversationId);
  const items = await extractBotItemsWithCatalog(
    found.conversation,
    found.messages,
    deps,
  );
  const draft = analyzeBotDraft(found.conversation, found.messages, { items });
  if (!opts?.force && isBotDraftDismissed(draft)) {
    return { status: "dismissed", conversationId };
  }
  return { status: "created", draft };
}

export type BotConfirmOutcome =
  | { status: "disabled"; code: "FEATURE_LOCKED" | "BOT_DISABLED"; message: string }
  | { status: "not_found" }
  | {
      status: "rejected";
      httpStatus: number;
      code: string;
      message: string;
      details?: unknown;
    }
  | {
      status: "created";
      orderId: string;
      orderNo: string;
      totalPoisha: number | null;
      pricing: ManualCreatePricing | null;
    };

/**
 * Staff one-tap confirm: re-computes the draft from the CURRENT thread
 * (never trusts a client copy) and creates the REAL order through
 * createManualOrder with source "inbox-bot" and an internal note that
 * names the bot engine + conversation, so the order's history is
 * truthful about its origin.
 *
 * Rejections (the draft stays editable in the existing conversion
 * panel in every case):
 *   - no usable phone            -> 422 BOT_PHONE_MISSING
 *   - any missing field          -> 422 BOT_DRAFT_INCOMPLETE
 *   - draft fails validation     -> 422 BOT_DRAFT_INVALID
 *   - confidence < 0.8           -> 422 BOT_LOW_CONFIDENCE
 *   - the create service's own failures pass through untouched.
 */
export async function confirmBotDraft(
  conversationId: string,
  actor: ManualOrderActor,
  deps: BotDeps = defaultBotDeps,
): Promise<BotConfirmOutcome> {
  const gate = await botGate(deps);
  if (!gate.ok) return { status: "disabled", code: gate.code, message: gate.message };
  const found = await deps.loadConversation(conversationId);
  if (!found) return { status: "not_found" };
  const { conversation } = found;
  const botItems = await extractBotItemsWithCatalog(conversation, found.messages, deps);
  const draft = analyzeBotDraft(conversation, found.messages, { items: botItems });

  if (!draft.phone) {
    return {
      status: "rejected",
      httpStatus: 422,
      code: "BOT_PHONE_MISSING",
      message:
        "বট গ্রাহকের ফোন নম্বর খুঁজে পায়নি — অর্ডার তৈরি করা যায়নি। ড্রাফটটি কনভার্সন প্যানেলে ঠিক করে নিন। / The bot found no customer phone number — no order was created. Fix the draft in the conversion panel.",
    };
  }
  if (draft.missingFields.length > 0) {
    return {
      status: "rejected",
      httpStatus: 422,
      code: "BOT_DRAFT_INCOMPLETE",
      message:
        "বট ড্রাফটে কিছু তথ্য বাকি আছে — অর্ডার তৈরি করা যায়নি। / The bot draft is missing information — no order was created.",
      details: { missingFields: draft.missingFields },
    };
  }
  if (!draft.ready || !draft.draft) {
    return {
      status: "rejected",
      httpStatus: 422,
      code: "BOT_DRAFT_INVALID",
      message:
        "বট ড্রাফটটি যাচাইয়ে পাস করেনি — অর্ডার তৈরি করা যায়নি। / The bot draft failed validation — no order was created.",
      details: { errors: draft.errors },
    };
  }
  if (!draft.confirmable) {
    return {
      status: "rejected",
      httpStatus: 422,
      code: "BOT_LOW_CONFIDENCE",
      message:
        "ঠিকানা পার্সার বা পণ্য শনাক্তকরণে আস্থা কম — এক ক্লিকে অর্ডার করা যাবে না। ড্রাফটটি কনভার্সন প্যানেলে যাচাই করে নিন। / Low address-parser or item-match confidence — one-tap confirm is not allowed. Review the draft in the conversion panel.",
      details: {
        addressConfidence: draft.addressConfidence,
        itemConfidence: draft.itemConfidence,
        itemsNeedStaffReview: draft.itemsNeedStaffReview,
        requiredConfidence: BOT_MIN_CONFIRM_CONFIDENCE,
      },
    };
  }

  // Catalog prices, exactly like the staff convert route: a variant
  // the catalog does not know keeps price 0 here and the shared
  // service fails it with VARIANT_NOT_FOUND before any money math.
  const items: ManualCreateInput["items"] = [];
  for (const item of draft.draft.items) {
    items.push({
      variantId: item.variantId,
      quantity: item.quantity,
      unitPricePoisha: (await deps.variantPrice(item.variantId)) ?? 0,
    });
  }

  const result = await deps.createOrder(
    {
      phone: draft.draft.phone,
      customerName: draft.draft.customerName,
      address: draft.draft.address,
      items,
      paymentMethod: "cod",
      source: "inbox-bot",
      internalNote: `বট ড্রাফট (${BOT_ENGINE}) থেকে তৈরি — স্টাফ এক ক্লিকে নিশ্চিত করেছেন — conversation ${conversation.id} (${conversation.channel}) / Created from bot draft (${BOT_ENGINE}), staff one-tap confirmed — conversation ${conversation.id} (${conversation.channel})`,
    },
    actor,
  );
  if (!result.ok) {
    return {
      status: "rejected",
      httpStatus: result.httpStatus,
      code: result.code,
      message: result.message,
      details: result.details,
    };
  }
  return {
    status: "created",
    orderId: result.orderId,
    orderNo: result.orderNo,
    totalPoisha: result.pricing?.totalPoisha ?? result.order?.totalPoisha ?? null,
    pricing: result.pricing,
  };
}
