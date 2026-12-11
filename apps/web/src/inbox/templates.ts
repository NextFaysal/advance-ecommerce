/**
 * WhatsApp template messages + conversation follow-up — W4 of the
 * inbox programme (audit: ~/workspace/ecommerce-platform/
 * inbox-fcommerce-audit-2026-12-11.md, gap 5: outside Meta's 24h
 * customer-service window free-form text is rejected — error 131047 —
 * and only an APPROVED template may be sent).
 *
 * What lives here:
 * - The 24h-window helpers (isWithin24h / windowExpiresAt) shared by
 *   the send-template, payment-link and follow-up routes.
 * - Pure template logic: {{n}} variable counting/validation/rendering
 *   and the two Graph payload builders (create + send). Unit-tested
 *   in templates.test.ts with no DB and no network.
 * - The local template registry (InboxWaTemplate) + Graph sync
 *   (GET /{waba_id}/message_templates) + Graph submission
 *   (POST /{waba_id}/message_templates).
 * - Template SEND (POST /{phone_number_id}/messages, type=template).
 * - Follow-up scheduling reads/writes (InboxConversation.followUpAt).
 *   It lives in this file because the W4 file-ownership list has no
 *   follow-up module and Next route files may not export helpers.
 *
 * Configuration (Settings meta.* keys, read server-side only):
 * - Registry sync/submit need meta.waba_id + meta.whatsapp_access_token
 *   (the Graph template APIs do not need the app secret).
 * - Template SEND goes through resolveMetaChannel("WHATSAPP") from
 *   send.ts, so "configured" keeps ONE definition with the text path
 *   (core app_secret/verify-token + phone_number_id + token).
 * Tokens ride only the Authorization header to graph.facebook.com and
 * are NEVER logged, returned, or serialised; config results expose
 * booleans and missing KEY NAMES only (the send.ts rule).
 *
 * Honesty contract:
 * - A template is APPROVED only when Meta says so (sync). Local create
 *   starts LOCAL; a successful Graph submission moves it to PENDING
 *   (approval is Meta's decision, hours-to-days); a failed/unconfigured
 *   submission leaves it LOCAL and the error is returned to staff —
 *   never a fake APPROVED, never a fake "submitted".
 * - Send refuses a template whose local status is not APPROVED
 *   (TEMPLATE_NOT_APPROVED): Meta would reject it anyway, and staff
 *   get a clear local reason instead of a provider error. If Meta
 *   approved it but the registry is stale, staff sync first.
 * - An outbound TEMPLATE row (kind=TEMPLATE, deliveryStatus=SENT,
 *   metaJson {templateName, language, variables}) is persisted ONLY
 *   after Meta accepts and returns a platform message id — the same
 *   proof-of-acceptance rule as send.ts. Provider failure persists
 *   nothing. Provider success + local persist failure throws
 *   PERSIST_FAILED so staff check before resending (no blind double
 *   send).
 *
 * The settings reader, fetch, template lookup and persist fn are
 * injectable (the send.ts pattern) so the module is testable with
 * fakes and no DB.
 */
import { prisma } from "@advance-ecommerce/db";
import { getSetting } from "../lib/settings";
import type { MetaSettingsReader } from "./meta-channels";
import { META_GRAPH_BASE, resolveMetaChannel } from "./send";

export type { MetaSettingsReader };

const defaultReader: MetaSettingsReader = { getSetting };

type FetchLike = typeof fetch;

export class WaTemplateError extends Error {
  /**
   * INVALID_TEMPLATE | TEMPLATE_EXISTS | TEMPLATE_NOT_FOUND |
   * TEMPLATE_NOT_APPROVED | INVALID_VARIABLES | NOT_WHATSAPP |
   * NOT_CONFIGURED | NETWORK | HTTP_<status> | META_<provider code> |
   * UNRECOGNIZED_RESPONSE | PERSIST_FAILED | CONVERSATION_NOT_FOUND
   */
  readonly code: string;
  /** Setting KEY names when code is NOT_CONFIGURED — safe to show. */
  readonly missingFields?: string[];

  constructor(code: string, message: string, missingFields?: string[]) {
    super(message);
    this.name = "WaTemplateError";
    this.code = code;
    this.missingFields = missingFields;
  }
}

/* ------------------------------------------------------------------ */
/* 24h customer-service window (pure)                                  */
/* ------------------------------------------------------------------ */

export const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

/**
 * True when the customer wrote within the last 24h, i.e. free-form
 * text may still be sent. No inbound message ever (null/invalid)
 * means the window is CLOSED — template-only on WhatsApp, nothing on
 * Messenger/Instagram. A lastInboundAt slightly in the future (clock
 * skew between Meta and this server) counts as inside.
 */
export function isWithin24h(
  lastInboundAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastInboundAt) return false;
  const at = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);
  if (Number.isNaN(at)) return false;
  return now.getTime() - at < WINDOW_24H_MS;
}

/**
 * The conversation's last inbound time for window decisions. The
 * lastInboundAt column is preferred, but rows ingested before the
 * column was stamped (store.ts ingest path) carry null — deriving
 * from the newest INBOUND message keeps the window honest instead of
 * reporting every legacy conversation as permanently closed.
 */
export async function resolveLastInboundAtDb(
  conversationId: string,
  stored: Date | null,
): Promise<Date | null> {
  if (stored) return stored;
  const latest = await prisma.inboxMessage.findFirst({
    where: { conversationId, direction: "INBOUND" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return latest?.createdAt ?? null;
}

/** When the free-form window closes (null = no inbound ever). */
export function windowExpiresAt(
  lastInboundAt: Date | string | null | undefined,
): string | null {
  if (!lastInboundAt) return null;
  const at = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);
  if (Number.isNaN(at)) return null;
  return new Date(at + WINDOW_24H_MS).toISOString();
}

/* ------------------------------------------------------------------ */
/* Template body / variables (pure)                                    */
/* ------------------------------------------------------------------ */

export const WA_TEMPLATE_CATEGORIES = ["UTILITY", "MARKETING", "AUTHENTICATION"] as const;
export type WaTemplateCategory = (typeof WA_TEMPLATE_CATEGORIES)[number];

/** Meta template names: lowercase letters, digits, underscores only. */
export const WA_TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
/** Meta language codes: bn, en, en_US, … */
export const WA_TEMPLATE_LANGUAGE_PATTERN = /^[a-z]{2,3}(_[A-Z]{2})?$/;

const VARIABLE_PATTERN = /\{\{(\d+)\}\}/g;

/** Highest {{n}} index in the body (0 when there are no variables). */
export function countTemplateVariables(bodyText: string): number {
  let max = 0;
  for (const match of bodyText.matchAll(VARIABLE_PATTERN)) {
    const n = Number(match[1]);
    if (n > max) max = n;
  }
  return max;
}

export type TemplateBodyValidation =
  | { ok: true; variableCount: number }
  | { ok: false; error: string };

/**
 * Meta's body rules that can be checked locally: non-empty, variables
 * are sequential from {{1}} with no gaps ({{1}} {{3}} is rejected by
 * Meta), and the body may not start or end with a variable.
 */
export function validateTemplateBody(bodyText: string): TemplateBodyValidation {
  const body = bodyText.trim();
  if (body.length === 0) return { ok: false, error: "Template body text is empty." };
  if (body.length > 1024) {
    return { ok: false, error: "Template body text exceeds Meta's 1024-character limit." };
  }
  const seen = new Set<number>();
  for (const match of body.matchAll(VARIABLE_PATTERN)) seen.add(Number(match[1]));
  const variableCount = seen.size === 0 ? 0 : Math.max(...seen);
  for (let i = 1; i <= variableCount; i += 1) {
    if (!seen.has(i)) {
      return {
        ok: false,
        error: `Template variables must be sequential from {{1}} — {{${i}}} is missing.`,
      };
    }
  }
  if (/^\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}$/.test(body)) {
    return { ok: false, error: "Template body may not start or end with a variable." };
  }
  return { ok: true, variableCount };
}

/** Substitute {{1}}…{{n}} with the given values, in order. */
export function renderTemplateBody(bodyText: string, variables: readonly string[]): string {
  return bodyText.replace(VARIABLE_PATTERN, (whole, index: string) => {
    const value = variables[Number(index) - 1];
    return value === undefined ? whole : value;
  });
}

export type VariablesValidation = { ok: true } | { ok: false; error: string };

/** A send must supply exactly variableCount non-empty values. */
export function validateTemplateVariables(
  variableCount: number,
  variables: readonly string[],
): VariablesValidation {
  if (variables.length !== variableCount) {
    return {
      ok: false,
      error: `This template needs exactly ${variableCount} variable(s); ${variables.length} were given.`,
    };
  }
  if (variables.some((v) => typeof v !== "string" || v.trim().length === 0)) {
    return { ok: false, error: "Template variables may not be empty." };
  }
  if (variables.some((v) => /[\n\r\t]/.test(v))) {
    // Meta rejects newlines/tabs inside body parameters.
    return { ok: false, error: "Template variables may not contain newlines or tabs." };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Graph payload builders (pure)                                       */
/* ------------------------------------------------------------------ */

/** POST /{phone_number_id}/messages body for a template send. */
export function buildTemplateSendPayload(input: {
  to: string;
  templateName: string;
  language: string;
  variables: readonly string[];
}): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    // wa_id is digits-only (country code + number, no "+").
    to: input.to.replace(/\D/g, ""),
    type: "template",
    template: {
      name: input.templateName,
      language: { code: input.language },
      ...(input.variables.length > 0
        ? {
            components: [
              {
                type: "body",
                parameters: input.variables.map((text) => ({ type: "text", text })),
              },
            ],
          }
        : {}),
    },
  };
}

/**
 * POST /{waba_id}/message_templates body. Meta requires example values
 * for every body variable at creation time, so samples are supplied.
 */
export function buildTemplateCreatePayload(input: {
  name: string;
  language: string;
  category: WaTemplateCategory;
  bodyText: string;
  variableCount: number;
}): Record<string, unknown> {
  return {
    name: input.name,
    language: input.language,
    category: input.category,
    components: [
      {
        type: "BODY",
        text: input.bodyText,
        ...(input.variableCount > 0
          ? {
              example: {
                body_text: [
                  Array.from({ length: input.variableCount }, (_, i) => `example${i + 1}`),
                ],
              },
            }
          : {}),
      },
    ],
  };
}

/**
 * Map a Meta template status onto the registry vocabulary
 * (LOCAL|PENDING|APPROVED|REJECTED). Unknown Meta states (PAUSED,
 * DISABLED, …) are stored verbatim rather than disguised — they are
 * not APPROVED, so sending stays blocked either way.
 */
export function mapMetaTemplateStatus(status: unknown): string {
  const raw = typeof status === "string" ? status.toUpperCase() : "";
  if (raw === "APPROVED") return "APPROVED";
  if (raw === "PENDING" || raw === "IN_APPEAL" || raw === "PENDING_DELETION") return "PENDING";
  if (raw === "REJECTED") return "REJECTED";
  return raw || "PENDING";
}

export interface GraphTemplateRow {
  name: string;
  language: string;
  category: string;
  bodyText: string;
  variableCount: number;
  status: string;
  metaId: string | null;
}

/** Parse a GET /{waba_id}/message_templates response body (pure). */
export function parseGraphTemplateList(body: unknown): {
  rows: GraphTemplateRow[];
  skipped: number;
} {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return { rows: [], skipped: 0 };
  const rows: GraphTemplateRow[] = [];
  let skipped = 0;
  for (const entry of data) {
    const item = entry as {
      id?: unknown;
      name?: unknown;
      language?: unknown;
      status?: unknown;
      category?: unknown;
      components?: unknown;
    } | null;
    const components = Array.isArray(item?.components) ? item.components : [];
    const bodyComponent = components.find(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as { type?: unknown }).type === "string" &&
        ((c as { type: string }).type.toUpperCase() === "BODY"),
    ) as { text?: unknown } | undefined;
    if (
      typeof item?.name !== "string" ||
      typeof item?.language !== "string" ||
      typeof bodyComponent?.text !== "string"
    ) {
      skipped += 1;
      continue;
    }
    rows.push({
      name: item.name,
      language: item.language,
      category: typeof item.category === "string" ? item.category.toUpperCase() : "UTILITY",
      bodyText: bodyComponent.text,
      variableCount: countTemplateVariables(bodyComponent.text),
      status: mapMetaTemplateStatus(item.status),
      metaId: typeof item.id === "string" ? item.id : null,
    });
  }
  return { rows, skipped };
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface WaTemplateConfig {
  configured: boolean;
  /** Setting KEY names that are absent/empty — names only, safe to show. */
  missingFields: string[];
  /** Server-side only. Never serialise a WaTemplateConfig. */
  wabaId?: string;
  whatsappAccessToken?: string;
}

function present(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Registry sync/submit config: meta.waba_id + meta.whatsapp_access_token. */
export async function resolveWaTemplateConfig(
  reader: MetaSettingsReader = defaultReader,
): Promise<WaTemplateConfig> {
  const [wabaId, whatsappAccessToken] = await Promise.all([
    reader.getSetting("meta.waba_id").then(present),
    reader.getSetting("meta.whatsapp_access_token").then(present),
  ]);
  const missingFields: string[] = [];
  if (!wabaId) missingFields.push("meta.waba_id");
  if (!whatsappAccessToken) missingFields.push("meta.whatsapp_access_token");
  return {
    configured: missingFields.length === 0,
    missingFields,
    wabaId,
    whatsappAccessToken,
  };
}

/* ------------------------------------------------------------------ */
/* Graph HTTP (one place; token only in the Authorization header)      */
/* ------------------------------------------------------------------ */

async function graphRequest(input: {
  url: string;
  token: string;
  method: "GET" | "POST";
  body?: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<unknown> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(input.url, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${input.token}`,
        "Content-Type": "application/json",
      },
      ...(input.body ? { body: JSON.stringify(input.body) } : {}),
    });
  } catch {
    // No error detail: fetch errors can embed the URL (send.ts rule).
    throw new WaTemplateError("NETWORK", "Could not reach Meta (network error or timeout).");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { message?: unknown; code?: unknown } } | null)?.error;
    const message = typeof err?.message === "string" ? err.message : null;
    const code = typeof err?.code === "number" ? err.code : null;
    throw new WaTemplateError(
      code !== null ? `META_${code}` : `HTTP_${res.status}`,
      message ? `Meta rejected the request: ${message}` : `Meta returned HTTP ${res.status}.`,
    );
  }
  return body;
}

/* ------------------------------------------------------------------ */
/* Local registry (InboxWaTemplate)                                    */
/* ------------------------------------------------------------------ */

export interface WaTemplateView {
  id: string;
  name: string;
  language: string;
  category: string;
  bodyText: string;
  variableCount: number;
  /** LOCAL|PENDING|APPROVED|REJECTED (or a verbatim Meta state). */
  status: string;
  metaId: string | null;
  createdAt: string;
  updatedAt: string;
}

type WaTemplateRow = NonNullable<Awaited<ReturnType<typeof prisma.inboxWaTemplate.findUnique>>>;

function rowToView(row: WaTemplateRow): WaTemplateView {
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    category: row.category,
    bodyText: row.bodyText,
    variableCount: row.variableCount,
    status: row.status,
    metaId: row.metaId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listWaTemplatesDb(): Promise<WaTemplateView[]> {
  const rows = await prisma.inboxWaTemplate.findMany({
    orderBy: [{ name: "asc" }, { language: "asc" }],
  });
  return rows.map(rowToView);
}

export async function getWaTemplateDb(
  name: string,
  language: string,
): Promise<WaTemplateView | null> {
  const row = await prisma.inboxWaTemplate.findUnique({
    where: { name_language: { name, language } },
  });
  return row ? rowToView(row) : null;
}

export interface CreateWaTemplateInput {
  name: string;
  language?: string;
  category?: WaTemplateCategory;
  bodyText: string;
}

export type TemplateSubmission =
  | { ok: true; status: "PENDING"; metaId: string | null }
  | { ok: false; code: string; error: string; missingFields?: string[] };

/**
 * Create a template locally, then submit it to Meta when the WABA is
 * configured. The local row ALWAYS lands first (status LOCAL) so the
 * merchant's draft is never lost; submission success moves it to
 * PENDING with Meta's id, submission failure/unconfigured leaves it
 * LOCAL and reports the honest reason. Approval is Meta's — this
 * function never produces APPROVED.
 */
export async function createWaTemplate(
  input: CreateWaTemplateInput,
  deps: { reader?: MetaSettingsReader; fetchImpl?: FetchLike } = {},
): Promise<{ template: WaTemplateView; submission: TemplateSubmission }> {
  const name = input.name.trim();
  const language = (input.language ?? "bn").trim();
  const category = input.category ?? "UTILITY";
  const bodyText = input.bodyText.trim();
  if (!WA_TEMPLATE_NAME_PATTERN.test(name)) {
    throw new WaTemplateError(
      "INVALID_TEMPLATE",
      "Template name may contain only lowercase letters, digits and underscores.",
    );
  }
  if (!WA_TEMPLATE_LANGUAGE_PATTERN.test(language)) {
    throw new WaTemplateError(
      "INVALID_TEMPLATE",
      "Template language must be a Meta language code such as bn, en or en_US.",
    );
  }
  const bodyCheck = validateTemplateBody(bodyText);
  if (!bodyCheck.ok) throw new WaTemplateError("INVALID_TEMPLATE", bodyCheck.error);

  let row: WaTemplateRow;
  try {
    row = await prisma.inboxWaTemplate.create({
      data: {
        name,
        language,
        category,
        bodyText,
        variableCount: bodyCheck.variableCount,
        status: "LOCAL",
      },
    });
  } catch (err) {
    if ((err as { code?: unknown })?.code === "P2002") {
      throw new WaTemplateError(
        "TEMPLATE_EXISTS",
        `A template named "${name}" (${language}) already exists in the registry.`,
      );
    }
    throw err;
  }

  const config = await resolveWaTemplateConfig(deps.reader ?? defaultReader);
  if (!config.configured) {
    return {
      template: rowToView(row),
      submission: {
        ok: false,
        code: "NOT_CONFIGURED",
        error:
          "WhatsApp Business Account is not configured, so the template was saved locally only and NOT submitted to Meta. / WhatsApp Business Account সেটআপ করা নেই — টেমপ্লেট শুধু লোকালি সেভ হয়েছে, Meta-তে জমা হয়নি।",
        missingFields: config.missingFields,
      },
    };
  }

  try {
    const body = await graphRequest({
      url: `${META_GRAPH_BASE}/${config.wabaId}/message_templates`,
      token: config.whatsappAccessToken!,
      method: "POST",
      body: buildTemplateCreatePayload({
        name,
        language,
        category,
        bodyText,
        variableCount: bodyCheck.variableCount,
      }),
      fetchImpl: deps.fetchImpl,
    });
    const metaId =
      typeof (body as { id?: unknown } | null)?.id === "string"
        ? ((body as { id: string }).id as string)
        : null;
    const updated = await prisma.inboxWaTemplate.update({
      where: { id: row.id },
      data: { status: "PENDING", metaId },
    });
    return { template: rowToView(updated), submission: { ok: true, status: "PENDING", metaId } };
  } catch (err) {
    if (err instanceof WaTemplateError) {
      return {
        template: rowToView(row),
        submission: { ok: false, code: err.code, error: err.message },
      };
    }
    throw err;
  }
}

/**
 * Pull the WABA's templates from Meta into the local registry
 * (upsert by name+language). This is the ONLY path that can set
 * APPROVED/REJECTED locally — Meta's word, copied verbatim.
 * Unconfigured -> WaTemplateError NOT_CONFIGURED (honest, no fake
 * empty success).
 */
export async function syncWaTemplatesFromGraph(
  deps: { reader?: MetaSettingsReader; fetchImpl?: FetchLike } = {},
): Promise<{ synced: number; skipped: number; templates: WaTemplateView[] }> {
  const config = await resolveWaTemplateConfig(deps.reader ?? defaultReader);
  if (!config.configured) {
    throw new WaTemplateError(
      "NOT_CONFIGURED",
      "WhatsApp Business Account is not configured (missing: " +
        config.missingFields.join(", ") +
        ") — templates cannot be synced from Meta. / WhatsApp Business Account সেটআপ করা নেই — Meta থেকে টেমপ্লেট সিঙ্ক করা যাবে না।",
      config.missingFields,
    );
  }
  const body = await graphRequest({
    url:
      `${META_GRAPH_BASE}/${config.wabaId}/message_templates` +
      "?fields=name,language,status,category,components&limit=100",
    token: config.whatsappAccessToken!,
    method: "GET",
    fetchImpl: deps.fetchImpl,
  });
  const { rows, skipped } = parseGraphTemplateList(body);
  for (const row of rows) {
    await prisma.inboxWaTemplate.upsert({
      where: { name_language: { name: row.name, language: row.language } },
      create: { ...row },
      update: {
        category: row.category,
        bodyText: row.bodyText,
        variableCount: row.variableCount,
        status: row.status,
        metaId: row.metaId,
      },
    });
  }
  return { synced: rows.length, skipped, templates: await listWaTemplatesDb() };
}

/* ------------------------------------------------------------------ */
/* Template send                                                       */
/* ------------------------------------------------------------------ */

/**
 * The persisted outbound template message. kind=TEMPLATE is not yet in
 * the MessageKind union (src/inbox/types.ts, owned by another wave),
 * so this module carries its own view shape.
 */
export interface SentTemplateMessage {
  id: string;
  conversationId: string;
  direction: "OUTBOUND";
  kind: "TEMPLATE";
  /** Rendered body (variables substituted) — what the customer reads. */
  text: string;
  externalMessageId: string;
  deliveryStatus: "SENT";
  metaJson: { templateName: string; language: string; variables: string[] };
  sentAt: string;
}

export interface TemplateConversationRef {
  id: string;
  channel: string;
  externalThreadId: string;
  lastInboundAt: Date | string | null;
}

export interface SendWaTemplateDeps {
  reader?: MetaSettingsReader;
  fetchImpl?: FetchLike;
  /** Defaults to the DB registry lookup. */
  findTemplate?: (name: string, language: string) => Promise<WaTemplateView | null>;
  /** Defaults to the DB write. Called ONLY after provider success. */
  persist?: (input: {
    conversationId: string;
    channel: string;
    externalMessageId: string;
    text: string;
    metaJson: SentTemplateMessage["metaJson"];
  }) => Promise<SentTemplateMessage>;
  now?: Date;
}

async function persistTemplateMessageDb(input: {
  conversationId: string;
  channel: string;
  externalMessageId: string;
  text: string;
  metaJson: SentTemplateMessage["metaJson"];
}): Promise<SentTemplateMessage> {
  const row = await prisma.inboxMessage.create({
    data: {
      conversationId: input.conversationId,
      channel: input.channel,
      externalMessageId: input.externalMessageId,
      direction: "OUTBOUND",
      kind: "TEMPLATE",
      body: input.text,
      deliveryStatus: "SENT",
      metaJson: input.metaJson,
    },
  });
  return {
    id: row.id,
    conversationId: row.conversationId,
    direction: "OUTBOUND",
    kind: "TEMPLATE",
    text: input.text,
    externalMessageId: input.externalMessageId,
    deliveryStatus: "SENT",
    metaJson: input.metaJson,
    sentAt: row.createdAt.toISOString(),
  };
}

/**
 * Send an APPROVED template to a WhatsApp conversation. Works inside
 * AND outside the 24h window (that is the point of templates); the
 * outcome reports within24h so the UI can warn that free-form text
 * would have been free inside the window.
 */
export async function sendWaTemplateMessage(
  input: {
    conversation: TemplateConversationRef;
    templateName: string;
    language?: string;
    variables?: readonly string[];
  },
  deps: SendWaTemplateDeps = {},
): Promise<{
  message: SentTemplateMessage;
  platformMessageId: string;
  within24h: boolean;
  windowExpiresAt: string | null;
}> {
  const { conversation } = input;
  if (conversation.channel !== "WHATSAPP") {
    throw new WaTemplateError(
      "NOT_WHATSAPP",
      "Template messages exist only on WhatsApp. This conversation is on " +
        conversation.channel +
        ". / টেমপ্লেট বার্তা শুধু WhatsApp-এ যায়।",
    );
  }
  const language = (input.language ?? "bn").trim();
  const variables = [...(input.variables ?? [])];
  const findTemplate = deps.findTemplate ?? getWaTemplateDb;
  const template = await findTemplate(input.templateName.trim(), language);
  if (!template) {
    throw new WaTemplateError(
      "TEMPLATE_NOT_FOUND",
      `No template named "${input.templateName}" (${language}) in the registry. Sync from Meta or create it first.`,
    );
  }
  if (template.status !== "APPROVED") {
    throw new WaTemplateError(
      "TEMPLATE_NOT_APPROVED",
      `Template "${template.name}" (${template.language}) is ${template.status}, not APPROVED — Meta would reject the send. Sync templates to refresh the status. / টেমপ্লেটটি এখনো APPROVED হয়নি (${template.status}) — পাঠানো যাবে না।`,
    );
  }
  const variablesCheck = validateTemplateVariables(template.variableCount, variables);
  if (!variablesCheck.ok) {
    throw new WaTemplateError("INVALID_VARIABLES", variablesCheck.error);
  }

  const resolved = await resolveMetaChannel("WHATSAPP", deps.reader ?? defaultReader);
  if (!resolved.configured) {
    throw new WaTemplateError(
      "NOT_CONFIGURED",
      "WhatsApp channel is not configured (missing: " +
        resolved.missingFields.join(", ") +
        ") — the template was not sent. / WhatsApp চ্যানেল সেটআপ করা নেই — টেমপ্লেট পাঠানো হয়নি।",
      resolved.missingFields,
    );
  }

  const body = await graphRequest({
    url: `${META_GRAPH_BASE}/${resolved.whatsappPhoneNumberId}/messages`,
    token: resolved.whatsappAccessToken!,
    method: "POST",
    body: buildTemplateSendPayload({
      to: conversation.externalThreadId,
      templateName: template.name,
      language: template.language,
      variables,
    }),
    fetchImpl: deps.fetchImpl,
  });
  const platformMessageId = (body as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id;
  if (typeof platformMessageId !== "string" || platformMessageId.length === 0) {
    throw new WaTemplateError(
      "UNRECOGNIZED_RESPONSE",
      "Meta accepted the request but returned no message id — the template was NOT recorded as sent.",
    );
  }

  const text = renderTemplateBody(template.bodyText, variables);
  const metaJson = { templateName: template.name, language: template.language, variables };
  let message: SentTemplateMessage;
  try {
    message = await (deps.persist ?? persistTemplateMessageDb)({
      conversationId: conversation.id,
      channel: conversation.channel,
      externalMessageId: platformMessageId,
      text,
      metaJson,
    });
  } catch {
    throw new WaTemplateError(
      "PERSIST_FAILED",
      "Meta accepted the template but saving it to the inbox failed. Check the channel before resending to avoid a duplicate.",
    );
  }
  const now = deps.now ?? new Date();
  return {
    message,
    platformMessageId,
    within24h: isWithin24h(conversation.lastInboundAt, now),
    windowExpiresAt: windowExpiresAt(conversation.lastInboundAt),
  };
}

/* ------------------------------------------------------------------ */
/* Follow-up scheduling (InboxConversation.followUpAt)                 */
/* ------------------------------------------------------------------ */

/** Default follow-up delay: setting f_commerce.follow_up_hours (24). */
export async function resolveFollowUpHours(
  reader: MetaSettingsReader = defaultReader,
): Promise<number> {
  const raw = await reader.getSetting("f_commerce.follow_up_hours").catch(() => null);
  const parsed = raw === null ? NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 24;
  return Math.min(parsed, 24 * 30);
}

export async function setFollowUpDb(
  conversationId: string,
  followUpAt: Date,
): Promise<{ id: string; followUpAt: string } | null> {
  const existing = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { id: true },
  });
  if (!existing) return null;
  const row = await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { followUpAt },
    select: { id: true, followUpAt: true },
  });
  return { id: row.id, followUpAt: row.followUpAt!.toISOString() };
}

export async function clearFollowUpDb(conversationId: string): Promise<boolean> {
  const existing = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { id: true },
  });
  if (!existing) return false;
  await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { followUpAt: null },
  });
  return true;
}

export interface DueFollowUp {
  conversationId: string;
  channel: string;
  customerDisplayName: string;
  status: string;
  followUpAt: string;
  lastInboundAt: string | null;
  within24h: boolean;
  windowExpiresAt: string | null;
}

/** Conversations whose follow-up time has arrived, oldest due first. */
export async function listDueFollowUpsDb(
  now: Date = new Date(),
  limit = 100,
): Promise<DueFollowUp[]> {
  const rows = await prisma.inboxConversation.findMany({
    where: { followUpAt: { not: null, lte: now } },
    orderBy: { followUpAt: "asc" },
    take: Math.min(Math.max(limit, 1), 200),
    select: {
      id: true,
      channel: true,
      customerName: true,
      status: true,
      followUpAt: true,
      lastInboundAt: true,
    },
  });
  // Same legacy-row derivation as resolveLastInboundAtDb, batched:
  // conversations whose column was never stamped get their newest
  // INBOUND message time.
  const unstampedIds = rows.filter((r) => !r.lastInboundAt).map((r) => r.id);
  const derived = new Map<string, Date>();
  if (unstampedIds.length > 0) {
    const inboundRows = await prisma.inboxMessage.findMany({
      where: { conversationId: { in: unstampedIds }, direction: "INBOUND" },
      orderBy: [{ conversationId: "asc" }, { createdAt: "desc" }],
      distinct: ["conversationId"],
      select: { conversationId: true, createdAt: true },
    });
    for (const inbound of inboundRows) derived.set(inbound.conversationId, inbound.createdAt);
  }
  return rows.map((row) => {
    const lastInboundAt = row.lastInboundAt ?? derived.get(row.id) ?? null;
    return {
      conversationId: row.id,
      channel: row.channel,
      customerDisplayName: row.customerName ?? "",
      status: row.status,
      followUpAt: row.followUpAt!.toISOString(),
      lastInboundAt: lastInboundAt ? lastInboundAt.toISOString() : null,
      within24h: isWithin24h(lastInboundAt, now),
      windowExpiresAt: windowExpiresAt(lastInboundAt),
    };
  });
}
