/**
 * RETIRED (W1, inbox audit 2026-12-11) — inert stub, do not revive.
 *
 * This module was the legacy duplicate F-commerce channel path: an
 * env-token webhook parser with a hardcoded verify-token fallback and
 * an outbound sender that reported fake success (`sent: true` with a
 * fabricated local id) when no token was configured or Meta rejected
 * the call. It had no send caller, but keeping it in the production
 * tree invited wiring the wrong endpoint.
 *
 * The ONLY channel path is ADV-6:
 *   - receive: src/inbox/meta-channels.ts behind
 *     POST/GET /api/v1/public/meta/webhook (signature-verified,
 *     credentials from encrypted Admin Settings, never env/code);
 *   - send: src/inbox/send.ts (provider failure surfaces honestly,
 *     nothing is ever recorded as sent that did not leave).
 * The legacy /api/v1/public/inbox/webhook route answers 410 Gone.
 *
 * Kept as an empty module (instead of deleting the file) so snapshot
 * pushes — which never delete — cannot leave the dangerous version
 * live in the remote tree.
 */
export {};
