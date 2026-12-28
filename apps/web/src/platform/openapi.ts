/**
 * OpenAPI 3.1 document builder — Agent 37.
 *
 * The document is built programmatically from API_ROUTE_REGISTRY below:
 * one entry per (method, path) operation that actually exists as a
 * route.ts handler under app/api. The registry is the single source for
 * this spec — a checker can derive each entry's route file from its path
 * (`/api/v1/admin/orders/{id}` -> `app/api/v1/admin/orders/[id]/route.ts`)
 * and compare methods against the filesystem.
 *
 * Excluded from the published document (entries carry
 * `includeInSpec: false` + a reason): the signature-verified third-party
 * webhook callbacks and payment-gateway callback/IPN endpoints, the
 * OAuth provider redirect targets, and the internal probes (system
 * health, DB keep-warm). They stay in the registry so the filesystem
 * check accounts for every route file.
 *
 * Auth model: admin operations use the `admin_session` httpOnly cookie
 * plus a server-side permission check (fail-closed). Partner operations
 * use a scoped Bearer API key (the hash-only partner keys from
 * src/webhooks/api-keys). Public operations need no session (a few are
 * the signed-in customer's own, via the `customer_session` cookie);
 * /pay/{token} is capability-based (the token IS the credential, looked
 * up by hash only).
 *
 * No secrets, tokens, or internal notes are emitted — summaries only.
 */
import { displayStoreName } from "@/identity/types";

export type ApiAuth = "admin" | "public" | "partner";

export interface ApiRouteEntry {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** OpenAPI-style path, e.g. /api/v1/admin/orders/{id} */
  path: string;
  auth: ApiAuth;
  summary: string;
  includeInSpec: boolean;
  exclusionReason?: string;
}

function r(
  method: ApiRouteEntry["method"],
  path: string,
  auth: ApiAuth,
  summary: string,
): ApiRouteEntry {
  return { method, path, auth, summary, includeInSpec: true };
}

function x(
  method: ApiRouteEntry["method"],
  path: string,
  auth: ApiAuth,
  summary: string,
  exclusionReason: string,
): ApiRouteEntry {
  return { method, path, auth, summary, includeInSpec: false, exclusionReason };
}

export const API_ROUTE_REGISTRY: readonly ApiRouteEntry[] = [
  // ---- The spec endpoint itself --------------------------------------
  r("GET", "/api/openapi.json", "public", "This OpenAPI document"),

  // ---- Admin: auth ---------------------------------------------------
  r("POST", "/api/v1/admin/auth/login", "public", "Staff login (identifier + password, rate limited); may require a 2FA step"),
  r("POST", "/api/v1/admin/auth/verify-2fa", "public", "Verify the TOTP code from the pending-login cookie and create the admin session"),
  r("POST", "/api/v1/admin/auth/2fa/confirm", "admin", "Self-service TOTP enrolment — confirm step"),
  r("GET", "/api/v1/admin/auth/2fa/enroll", "admin", "Self-service TOTP enrolment — start (POST) + status (GET)"),
  r("POST", "/api/v1/admin/auth/2fa/enroll", "admin", "Self-service TOTP enrolment — start (POST) + status (GET)"),
  r("POST", "/api/v1/admin/auth/accept-invite", "public", "Accept a staff invite: the one-time invite token is verified and burned, the invitee sets their password and the account activates"),
  r("GET", "/api/v1/admin/auth/passkey/credentials", "admin", "List the signed-in staff member's own passkeys (self-service only)"),
  r("DELETE", "/api/v1/admin/auth/passkey/credentials", "admin", "Delete one of the signed-in staff member's own passkeys (self-service only)"),
  r("POST", "/api/v1/admin/auth/passkey/login/options", "public", "Step 1 of staff passkey sign-in (doc 23 wave 55). Mirrors the password login route's pre-credential defences exactly: the same rate-limit key"),
  r("POST", "/api/v1/admin/auth/passkey/login/verify", "public", "Step 2 of staff passkey sign-in. Body: { response } — the AuthenticationResponseJSON from the browser. On a verified assertion this creates the SAME"),
  r("POST", "/api/v1/admin/auth/passkey/register/options", "admin", "Step 1 of staff passkey registration (doc 23 wave 55). Requires the caller's own authenticated admin session (same guard as the TOTP enrolment"),
  r("POST", "/api/v1/admin/auth/passkey/register/verify", "admin", "Step 2 of staff passkey registration. Body: { response, deviceLabel } where response is the RegistrationResponseJSON produced by the browser's"),
  r("GET", "/api/v1/admin/auth/session", "admin", "Current staff session identity for admin client components (display-safe id, name, email and role name of the caller's own session only)"),

  // ---- Admin: orders / customers -------------------------------------
  r("GET", "/api/v1/admin/orders", "admin", "List orders with filters"),
  r("POST", "/api/v1/admin/orders", "admin", "Bulk order action (validated + audited; enqueues a bulk-actions job processed in-process by processBulkJob)"),
  r("GET", "/api/v1/admin/orders/{id}", "admin", "Order detail"),
  r("PATCH", "/api/v1/admin/orders/{id}", "admin", "Transition order status through the state machine (reason required for cancel/refund)"),
  r("GET", "/api/v1/admin/orders/feed", "admin", "Order feed stream (SSE contract; live flag in payload)"),
  r("GET", "/api/v1/admin/jobs/{id}", "admin", "Bulk job status with per-order results (in-process demo processor; the BullMQ worker will run the same processBulkJob)"),
  r("GET", "/api/v1/admin/customers", "admin", "List customers (phones masked by default)"),
  r("GET", "/api/v1/admin/customers/{id}", "admin", "Customer profile with order summary"),
  r("GET", "/api/v1/admin/customers/{id}/profile", "admin", "Customer CRM profile extras: addresses, loyalty wallet, notes, activity (Wave 2A)"),
  r("POST", "/api/v1/admin/customers/{id}/notes", "admin", "Append a customer CRM note (customers.edit, audited)"),
  r("POST", "/api/v1/admin/customers/{id}/tags", "admin", "Add a customer tag (customers.edit, audited)"),
  r("DELETE", "/api/v1/admin/customers/{id}/tags", "admin", "Remove a customer tag via ?tag= (customers.edit, audited)"),
  r("POST", "/api/v1/admin/customers/{id}/block", "admin", "Block/unblock a customer (customers.block, reason required to block, audited)"),
  r("POST", "/api/v1/admin/customers/{id}/sms", "admin", "Send a staff-composed SMS to the customer (customers.edit, audited)"),
  r("POST", "/api/v1/admin/customers", "admin", "Create a customer manually (customers.edit, audited)"),
  r("PATCH", "/api/v1/admin/customers/{id}", "admin", "Edit customer name/email/birthDate/tags/phone (customers.edit, audited)"),
  r("POST", "/api/v1/admin/customers/{id}/anonymize", "admin", "Anonymize a customer from admin (customers.edit, confirm + reason, audited)"),
  r("GET", "/api/v1/admin/customers/export", "admin", "Export filtered customers as CSV (customers.export; phone masked without view_full_phone, audited)"),
  r("POST", "/api/v1/admin/customers/import", "admin", "Import customers from CSV with dry-run preview (customers.import, audited)"),
  r("POST", "/api/v1/admin/customers/merge", "admin", "Merge a duplicate customer into a survivor (customers.merge, audited)"),
  r("GET", "/api/v1/admin/abandoned", "admin", "Admin abandoned-checkout list (wave 22, doc 17 batch O4)"),
  r("POST", "/api/v1/admin/abandoned/{id}/call-task", "admin", "Create a call-center follow-up task for an abandoned checkout (wave 22, doc 17 O4)"),
  r("POST", "/api/v1/admin/abandoned/{id}/convert", "admin", "Convert an abandoned checkout into a REAL order (wave 22, doc 17 O4)"),
  r("POST", "/api/v1/admin/abandoned/{id}/dismiss", "admin", "Dismiss an abandoned checkout (wave 22, doc 17 O4)"),
  r("POST", "/api/v1/admin/abandoned/{id}/sms", "admin", "Send an SMS recovery message for an abandoned checkout"),
  r("POST", "/api/v1/admin/abandoned/{id}/whatsapp", "admin", "Generate a WhatsApp 1-Click Recovery Link for an abandoned checkout (Pillar 4 / Master Plan)"),
  r("GET", "/api/v1/admin/approvals", "admin", "List the manager approval queue (pending approval requests)"),
  r("POST", "/api/v1/admin/approvals/{id}/decide", "admin", "Decide one approval request (approve or reject; manager decision, audited)"),
  r("GET", "/api/v1/admin/orders/aging", "admin", "Admin orders aging board (doc 17, batch O6-2). Guard: orders.view"),
  r("GET", "/api/v1/admin/orders/delivery-costs", "admin", "Delivery-cost report over a date range (?from&to; doc 17, batch O8-2)"),
  r("GET", "/api/v1/admin/orders/drafts", "admin", "List draft orders, OPEN first (doc 17, batch O9-2; orders.view)"),
  r("POST", "/api/v1/admin/orders/drafts", "admin", "Create a draft order, or update an OPEN draft in place when the body carries an id (orders.create)"),
  r("GET", "/api/v1/admin/orders/drafts/{id}", "admin", "Get one draft order (orders.view)"),
  r("DELETE", "/api/v1/admin/orders/drafts/{id}", "admin", "Discard a draft order (OPEN → DISCARDED; not a hard delete — the row stays so the audit trail stays truthful)"),
  r("POST", "/api/v1/admin/orders/drafts/{id}/convert", "admin", "Convert a draft order into a REAL order (doc 17, batch O9-2) (orders.create) The draft's stored payload is re-run through createManualOrder"),
  r("POST", "/api/v1/admin/orders/import", "admin", "Bulk order import from CSV (doc 17 batch O4): one row per item, rows sharing a phone form one order (orders.create)"),
  r("GET", "/api/v1/admin/orders/kpis", "admin", "Admin order KPI pack (doc 17, batch O8-2). Guard: orders.view"),
  r("POST", "/api/v1/admin/orders/merge", "admin", "Order merge (ADV-19, doc 22)"),
  r("GET", "/api/v1/admin/orders/pos-sales", "admin", "POS sales for the orders team ?from&to (doc 17, batch O9-2). Guard: orders.view"),
  r("GET", "/api/v1/admin/orders/stale-unpaid", "admin", "Admin stale-unpaid work list (doc 17, O3). Query: ?hours= (default 24, clamped 1..720)"),
  r("GET", "/api/v1/admin/orders/workflow-stages", "admin", "Admin workflow-stages config API"),
  r("PUT", "/api/v1/admin/orders/workflow-stages", "admin", "Admin workflow-stages config API"),
  r("GET", "/api/v1/admin/orders/{id}/edit", "admin", "Order line editing"),
  r("POST", "/api/v1/admin/orders/{id}/edit", "admin", "Order line editing"),
  r("GET", "/api/v1/admin/orders/{id}/invoice.pdf", "admin", "Download the order invoice as a PDF (ADV-29, doc 22)"),
  r("GET", "/api/v1/admin/orders/{id}/management", "admin", "Order management fields"),
  r("PATCH", "/api/v1/admin/orders/{id}/management", "admin", "Order management fields"),
  r("GET", "/api/v1/admin/orders/{id}/phone", "admin", "Reveal an order's full customer phone (audited; everywhere else on the orders path the phone is masked server-side)"),
  r("GET", "/api/v1/admin/orders/{id}/pickup-otp", "admin", "Pickup OTP status for the admin order page panel (ADV-19 remainder), guarded by orders.view. Returns whether the order is a pickup order at all"),
  r("POST", "/api/v1/admin/orders/{id}/pickup-otp/resend", "admin", "Staff re-issue a pickup OTP (ADV-19 remainder), guarded by orders.edit. Used when the original code expired (24h TTL), was exhausted (5 attempts), or"),
  r("POST", "/api/v1/admin/orders/{id}/pickup-otp/verify", "admin", "Staff verify the customer's pickup OTP at the counter (ADV-19 remainder), guarded by orders.edit. Body: { code: \"123456\" }"),
  r("GET", "/api/v1/admin/orders/{id}/refunds", "admin", "Admin order refunds"),
  r("POST", "/api/v1/admin/orders/{id}/refunds", "admin", "Admin order refunds"),
  r("PATCH", "/api/v1/admin/orders/{id}/refunds/{refundId}", "admin", "Admin refund status moves (doc 17, O0; permission payments.refund) Body: { to: \"SENT\" | \"CONFIRMED\" | \"CANCELLED\", reference?, reason? } Lifecycle (src/orders/refunds.ts): PENDING → SENT → CONFIRMED, and PENDING → CANCELLED"),
  r("GET", "/api/v1/admin/orders/{id}/returns", "admin", "Admin order returns"),
  r("POST", "/api/v1/admin/orders/{id}/returns", "admin", "Admin order returns"),
  r("GET", "/api/v1/admin/orders/{id}/shipments", "admin", "Admin order shipments"),
  r("POST", "/api/v1/admin/orders/{id}/shipments", "admin", "Admin order shipments"),
  r("POST", "/api/v1/admin/orders/{id}/shipments/recommendation", "admin", "Admin order booking recommendation Body: { items?: [{ orderItemId, quantity }] } — the lines staff are about to book (omitted/empty = all of the order's lines)"),
  r("POST", "/api/v1/admin/orders/{id}/shipments/{shipmentId}/deliver", "admin", "Mark one split booking delivered Staff-confirmed completion of a split parcel (e.g. the customer or the rider confirmed receipt over the phone)"),
  r("GET", "/api/v1/admin/orders/{id}/stage", "admin", "Admin order workflow stage"),
  r("POST", "/api/v1/admin/orders/{id}/stage", "admin", "Admin order workflow stage"),
  r("GET", "/api/v1/admin/returns", "admin", "Admin returns queue"),
  r("GET", "/api/v1/admin/returns/{id}", "admin", "Admin return detail + lifecycle"),
  r("POST", "/api/v1/admin/returns/{id}", "admin", "Admin return detail + lifecycle"),
  r("POST", "/api/v1/admin/returns/{id}/exchange", "admin", "Execute an exchange for a return: the posted replacement lines are shipped against the RMA (returns.manage)"),

  // ---- Admin: catalog ------------------------------------------------
  r("GET", "/api/v1/admin/products", "admin", "List products (admin view; all statuses by default, ?status=ACTIVE|DRAFT|ARCHIVED|ALL filters)"),
  r("POST", "/api/v1/admin/products", "admin", "Create a product with variants"),
  r("GET", "/api/v1/admin/products/{id}", "admin", "Product detail (admin view, includes cost)"),
  r("PATCH", "/api/v1/admin/products/{id}", "admin", "Update a product (price change requires a reason)"),
  r("POST", "/api/v1/admin/products/import", "admin", "Preview a CSV product import (per-row validation, nothing saved)"),
  r("POST", "/api/v1/admin/catalog/reindex", "admin", "Reindex active products into Meilisearch with Banglish synonyms"),
  r("GET", "/api/v1/admin/attributes", "admin", "List attribute sets (the ProductAttribute library; RBAC reuses the products permission keys)"),
  r("POST", "/api/v1/admin/attributes", "admin", "Create an attribute set (products.create; RBAC reuses the products keys)"),
  r("PATCH", "/api/v1/admin/attributes/{id}", "admin", "Update an attribute set (products.edit)"),
  r("DELETE", "/api/v1/admin/attributes/{id}", "admin", "Hard-delete an attribute set (products.delete; ProductAttribute has no soft delete)"),
  r("GET", "/api/v1/admin/brands", "admin", "List brands (RBAC reuses the products permission keys)"),
  r("POST", "/api/v1/admin/brands", "admin", "Create a brand (products.create)"),
  r("PATCH", "/api/v1/admin/brands/{id}", "admin", "Update a brand (products.edit)"),
  r("DELETE", "/api/v1/admin/brands/{id}", "admin", "Soft-delete a brand (products.delete, deletedAt; refused while in use)"),
  r("GET", "/api/v1/admin/categories", "admin", "List categories (RBAC reuses the products permission keys)"),
  r("POST", "/api/v1/admin/categories", "admin", "Create a category (products.create)"),
  r("PATCH", "/api/v1/admin/categories/{id}", "admin", "Update a category (products.edit)"),
  r("DELETE", "/api/v1/admin/categories/{id}", "admin", "Soft-delete a category (products.delete, deletedAt; refused while in use)"),
  r("GET", "/api/v1/admin/product-questions", "admin", "Q&A moderation queue"),
  r("PATCH", "/api/v1/admin/product-questions/{id}", "admin", "Moderate one question"),
  r("POST", "/api/v1/admin/products/ai-description", "admin", "Generate an AI bilingual product-description draft (+ SEO fields from the same generation) over the owner's configured AI provider (ADV-24, wave 57)"),
  r("POST", "/api/v1/admin/products/ai-seo", "admin", "Generate an AI SEO draft (seoTitleBn/seoTitleEn/seoDescriptionBn/seoDescriptionEn) over the owner's configured AI provider (ADV-24, wave 57)"),
  r("POST", "/api/v1/admin/products/bulk", "admin", "Bulk product-list power tools (bulk operations over the product list, audited; wave 13-3)"),
  r("POST", "/api/v1/admin/products/digital-upload", "admin", "Presigned direct-upload tickets for DIGITAL product files (wave 15, doc 16 P7). Permission: products.create. Feature flag: module.product_types (OFF -> 403"),
  r("GET", "/api/v1/admin/products/export", "admin", "Products CSV export, one row per variant. Mirrors the codebase's export convention (audit-log + call-center report exports): a `reason` query param is MANDATORY,"),
  r("POST", "/api/v1/admin/products/import/confirm", "admin", "Confirm a product import: applies the previewed CSV/XLSX rows to the catalog (P4 confirm step)"),
  r("POST", "/api/v1/admin/products/upload", "admin", "Presigned direct-upload tickets for product images (P1, doc 16). Permission: products.create, same as product create"),
  r("DELETE", "/api/v1/admin/products/{id}", "admin", "Delete a product"),
  r("POST", "/api/v1/admin/products/{id}/duplicate", "admin", "One-click product copy (Wave 13-3). Reads the full admin product and creates a DRAFT copy through the SAME create service as POST /api/v1/admin/products, so"),
  r("GET", "/api/v1/admin/products/{id}/license-keys", "admin", "List a product's license-key pool (products.edit, module.product_types)"),
  r("POST", "/api/v1/admin/products/{id}/license-keys", "admin", "Add license keys to a product's pool (products.edit, module.product_types)"),
  r("GET", "/api/v1/admin/products/{id}/related", "admin", "The product's MANUAL related picks (Wave 14-2, doc 16 §P6). The PDP resolves these first (live ones only, in this order) and fills the rest from the same category — see src/catalog/related.ts"),
  r("PUT", "/api/v1/admin/products/{id}/related", "admin", "The product's MANUAL related picks (Wave 14-2, doc 16 §P6). The PDP resolves these first (live ones only, in this order) and fills the rest from the same category — see src/catalog/related.ts"),

  // ---- Admin: payments / shipments -----------------------------------
  r("GET", "/api/v1/admin/payments/manual-trx", "admin", "List manual TrxID submissions awaiting review"),
  r("POST", "/api/v1/admin/payments/manual-trx", "admin", "Create or review a manual TrxID submission (duplicate method+TrxID refused)"),
  r("GET", "/api/v1/admin/payments/cod-settlement", "admin", "COD settlement summary (collected minus courier charge, poisha)"),
  r("GET", "/api/v1/admin/payments/sandbox", "admin", "List sandbox payment attempts"),
  r("GET", "/api/v1/admin/payments/emi", "admin", "Real EMI config doc payments.emi.config — banks, tenures, rates + bearer, min (settings.view; module.emi only)"),
  r("PUT", "/api/v1/admin/payments/emi", "admin", "Replace the EMI config doc { config, reason } — total validation, audited (settings.edit; module.emi only)"),
  r("POST", "/api/v1/admin/shipments", "admin", "Book a courier shipment (sandbox providers)"),
  r("POST", "/api/v1/admin/shipments/bulk", "admin", "Bulk-book Steadfast shipments (live bulk endpoint when configured, N>1; sandbox one-by-one otherwise)"),
  r("POST", "/api/v1/admin/shipments/cancel", "admin", "Cancel a booked shipment"),
  r("GET", "/api/v1/admin/shipments/track", "admin", "Track a shipment by tracking id"),
  r("GET", "/api/v1/admin/pos", "admin", "POS register state, current shift and catalog (database)"),
  r("POST", "/api/v1/admin/pos/shift", "admin", "Open or close a POS shift (cash variance flagged, never adjusted)"),
  r("POST", "/api/v1/admin/pos/sale", "admin", "Record a POS sale (database, idempotency key; creates no Order)"),
  r("POST", "/api/v1/admin/pos/scan", "admin", "Resolve a barcode/SKU scan against the POS catalog"),
  r("POST", "/api/v1/admin/payments/bkash/refund", "admin", "BKash LIVE gateway refund execution — ADV-4 (doc 22)"),
  r("GET", "/api/v1/admin/shipments/board", "admin", "Shipments board read — doc 21 W0-C (G3-7a)"),
  r("GET", "/api/v1/admin/shipping/smart-route", "admin", "Smart courier routing decision (query-param driven): scores the configured couriers and returns the recommended provider"),

  // ---- Admin: inventory / marketing / reports / CMS ------------------
  r("GET", "/api/v1/admin/inventory", "admin", "Inventory levels and low-stock list"),
  r("POST", "/api/v1/admin/inventory", "admin", "Record a stock movement (ledger only, reason required)"),
  r("GET", "/api/v1/admin/inventory/purchase-orders", "admin", "List purchase orders"),
  r("POST", "/api/v1/admin/inventory/purchase-orders", "admin", "Create a purchase order"),
  r("GET", "/api/v1/admin/coupons", "admin", "List coupons"),
  r("POST", "/api/v1/admin/coupons", "admin", "Create a coupon"),
  r("POST", "/api/v1/admin/coupons/apply", "admin", "Evaluate a coupon against a cart (no redemption recorded)"),
  r("GET", "/api/v1/admin/campaigns", "admin", "List bulk campaigns with recipient-fold counters + per-channel provider state + segment/template pickers (marketing.campaign or marketing.bulk_send)"),
  r("POST", "/api/v1/admin/campaigns", "admin", "Create a bulk campaign (SMS/email/WhatsApp/push) to a consented audience; sendNow dispatches one bounded batch (marketing.bulk_send)"),
  r("POST", "/api/v1/admin/campaigns/preview", "admin", "Audience reach preview: consented+reachable count and skip reasons per channel"),
  r("POST", "/api/v1/admin/campaigns/test-send", "admin", "Test-send one labelled message to the admin's own phone/email (marketing.bulk_send)"),
  r("GET", "/api/v1/admin/campaigns/{id}", "admin", "Campaign detail + per-recipient status rows (destination masked)"),
  r("POST", "/api/v1/admin/campaigns/{id}/send", "admin", "Dispatch one bounded, resumable batch; consent re-checked per batch (marketing.bulk_send)"),
  r("POST", "/api/v1/admin/campaigns/{id}/retry-failed", "admin", "Requeue failed recipients and dispatch one batch; skipped (no-consent) rows never retry (marketing.bulk_send)"),
  r("GET", "/api/v1/admin/loyalty", "admin", "Loyalty / referral / affiliate overview (DB ledger, balances derived)"),
  r("POST", "/api/v1/admin/loyalty", "admin", "Append a loyalty points adjustment entry (append-only ledger, reason required)"),
  r("GET", "/api/v1/admin/reports", "admin", "Sales / product / customer / courier report aggregates"),
  r("GET", "/api/v1/admin/reports/export", "admin", "Export a report as CSV"),
  r("GET", "/api/v1/admin/landing", "admin", "List campaign landing pages (database)"),
  r("POST", "/api/v1/admin/landing", "admin", "Create a campaign landing page (validated against the catalog; slug unique kebab)"),
  r("PATCH", "/api/v1/admin/landing/{id}", "admin", "Update a landing page: full page body (builder save, re-validated) or { status } transition (DRAFT/PUBLISHED/ARCHIVED; publishing re-validates)"),
  r("POST", "/api/v1/admin/landing/{id}/duplicate", "admin", "Duplicate a landing page as a DRAFT (fresh uniquified slug, deep-copied sections + SEO)"),
  r("DELETE", "/api/v1/admin/landing/{id}", "admin", "Delete a landing page (any status)"),
  r("GET", "/api/v1/admin/funnels", "admin", "List sales funnels (database)"),
  r("POST", "/api/v1/admin/funnels", "admin", "Create a sales funnel (step graph validated; offers store a discount rule + product ref, never a price)"),
  r("GET", "/api/v1/admin/funnels/{id}", "admin", "Sales funnel detail"),
  r("PATCH", "/api/v1/admin/funnels/{id}", "admin", "Update a funnel: full funnel body (builder save, graph re-validated) or { status } transition (DRAFT/PUBLISHED/ARCHIVED; publishing re-validates graph + step pages + live-catalog offer resolution)"),
  r("DELETE", "/api/v1/admin/funnels/{id}", "admin", "Delete a sales funnel (any status)"),
  r("GET", "/api/v1/admin/pages", "admin", "List CMS pages and posts"),
  r("POST", "/api/v1/admin/pages", "admin", "Create a CMS page or post"),
  r("GET", "/api/v1/admin/pages/{id}", "admin", "CMS page/post detail"),
  r("PUT", "/api/v1/admin/pages/{id}", "admin", "Replace a CMS page or post (slug rename records a redirect)"),
  r("DELETE", "/api/v1/admin/pages/{id}", "admin", "Delete a CMS page or post"),
  r("PATCH", "/api/v1/admin/coupons/{id}", "admin", "Coupon detail ({ isActive } toggle) only. There is no full update or delete endpoint: definitions are created via the collection POST and usage history (CouponUsage) must stay immutable"),
  r("GET", "/api/v1/admin/flash-sales", "admin", "List flash sales (marketing.campaign)"),
  r("POST", "/api/v1/admin/flash-sales", "admin", "Create a flash sale (marketing.campaign)"),
  r("GET", "/api/v1/admin/flash-sales/{id}", "admin", "Flash sale detail (items included)"),
  r("PUT", "/api/v1/admin/flash-sales/{id}", "admin", "Replace a flash sale in full (items included)"),
  r("PATCH", "/api/v1/admin/flash-sales/{id}", "admin", "Toggle a flash sale's isActive flag"),
  r("DELETE", "/api/v1/admin/flash-sales/{id}", "admin", "Soft-delete a flash sale (deletedAt)"),
  r("GET", "/api/v1/admin/gift-cards", "admin", "List gift cards with ledger-derived balances and effective status (marketing.coupon); the plaintext code is never stored"),
  r("POST", "/api/v1/admin/gift-cards", "admin", "Create a gift card (the plaintext code is never stored; balances are ledger-derived)"),
  r("POST", "/api/v1/admin/gift-cards/{id}/disable", "admin", "Disable a gift card (staff action, ADV-18)"),
  r("POST", "/api/v1/admin/grocery/weighted-prices/sync", "admin", "ADV-22 (doc 22)"),
  r("GET", "/api/v1/admin/inventory/depth", "admin", "Inventory depth report (ADV-20): ABC analysis + dead stock + expiring batches + batch overview + serial census, computed from real rows at read time (src/inventory/analytics.ts)"),
  r("POST", "/api/v1/admin/inventory/reorder/run", "admin", "Auto-reorder trigger (ADV-20): runs the reorder engine once and creates DRAFT purchase orders for variants at/below their reorder point (src/inventory/reorder.ts). Drafts only — nothing is ever sent to a supplier from here"),
  r("GET", "/api/v1/admin/marketing/birthday", "admin", "Birthday offers status: enabled, discount, last run with notification outcomes, issued total (marketing.campaign)"),
  r("POST", "/api/v1/admin/marketing/birthday/run", "admin", "Birthday offers run-now: issue deduped coupons + notify per consent via SMS/email/push (marketing.campaign)"),
  r("GET", "/api/v1/admin/marketing/broadcasts", "admin", "WhatsApp broadcasts (bulk-send engine) + consented audience counts + channel state + approved templates; legacy doc campaigns read-only"),
  r("POST", "/api/v1/admin/marketing/broadcasts", "admin", "Create a WhatsApp broadcast draft: consented audience (all/segment/newsletter-matched), approved template or free-form (marketing.bulk_send)"),
  r("POST", "/api/v1/admin/marketing/broadcasts/{id}/send", "admin", "Dispatch one bounded resumable batch via the bulk-send engine. Channel not configured records NOT_SENT/provider_not_configured — never as sent (marketing.bulk_send)"),
  r("GET", "/api/v1/admin/marketing/campaigns", "admin", "Presets, the saved docs, the category picker library, and the live validity of every configured coupon code (so the admin sees a code that has since expired, instead of trusting the doc)"),
  r("PUT", "/api/v1/admin/marketing/campaigns", "admin", "Save a marketing campaign document"),
  r("GET", "/api/v1/admin/marketing/experiments", "admin", "Experiment definitions plus, when ?stats=<expId> is given, that experiment's raw per-variant counts (descriptive only)"),
  r("PUT", "/api/v1/admin/marketing/experiments", "admin", "Save experiment definitions"),
  r("GET", "/api/v1/admin/marketing/spin-config", "admin", "Current config (as saved), the drawable draw customers actually face (odds over drawable segments), and the recent spin audit log (Redis, labelled ephemeral)"),
  r("PUT", "/api/v1/admin/marketing/spin-config", "admin", "Save the spin-wheel configuration (segments, odds and draw rules)"),
  r("GET", "/api/v1/admin/purchase-orders/{id}", "admin", "Purchase order receive detail — ADV-11b (doc 22): per-line ordered / received / remaining, the warehouse the next receive would book into, and the receive history (the PURCHASE_RECEIVE movements booked against this PO)"),
  r("POST", "/api/v1/admin/purchase-orders/{id}/receive", "admin", "Receive goods against a purchase order — ADV-11b (doc 22)"),
  r("POST", "/api/v1/admin/reports/builder", "admin", "Custom report PREVIEW (ADV-8)"),
  r("POST", "/api/v1/admin/reports/builder/export", "admin", "Watermarked CSV export of a custom report (ADV-8). SAME contract as the sales export (app/api/v1/admin/reports/export/route.ts): a reason is MANDATORY"),
  r("GET", "/api/v1/admin/reports/builder/saved", "admin", "Saved report definitions (ADV-8) — persisted as one JSON document in the Setting table (src/reports/saved-reports.ts; the CMS / call-center scripts-store pattern — no new table)"),
  r("POST", "/api/v1/admin/reports/builder/saved", "admin", "Saved report definitions (ADV-8) — persisted as one JSON document in the Setting table (src/reports/saved-reports.ts; the CMS / call-center scripts-store pattern — no new table)"),
  r("DELETE", "/api/v1/admin/reports/builder/saved", "admin", "Saved report definitions (ADV-8) — persisted as one JSON document in the Setting table (src/reports/saved-reports.ts; the CMS / call-center scripts-store pattern — no new table)"),
  r("GET", "/api/v1/admin/reports/builder/schedules", "admin", "Report delivery schedules (ADV-8) — persisted as one JSON document in the Setting table alongside the saved definitions"),
  r("POST", "/api/v1/admin/reports/builder/schedules", "admin", "Report delivery schedules (ADV-8) — persisted as one JSON document in the Setting table alongside the saved definitions"),
  r("DELETE", "/api/v1/admin/reports/builder/schedules", "admin", "Report delivery schedules (ADV-8) — persisted as one JSON document in the Setting table alongside the saved definitions"),
  r("POST", "/api/v1/admin/reports/builder/schedules/run-due", "admin", "Evaluate all schedules once (ADV-8). Until the worker host (ADV-1) runs a periodic tick, THIS is the trigger: an admin (or an external cron"),
  r("POST", "/api/v1/admin/reports/pdf", "admin", "PDF export of a custom report (ADV-29, doc 22), beside the builder's CSV export and under the SAME contract (app/api/v1/admin/reports/builder/export): a reason"),
  r("GET", "/api/v1/admin/reports/schedules", "admin", "Scheduled report delivery — top-level admin API (ADV-8, wave 52)"),
  r("PUT", "/api/v1/admin/reports/schedules", "admin", "Scheduled report delivery — top-level admin API (ADV-8, wave 52)"),
  r("GET", "/api/v1/admin/site-content", "admin", "Site content — header/footer menus + homepage hero slides"),
  r("PUT", "/api/v1/admin/site-content", "admin", "Site content — header/footer menus + homepage hero slides"),

  // ---- Admin: settings / system / setup ------------------------------
  r("GET", "/api/v1/admin/settings", "admin", "Public settings + per-provider enabled/configured booleans"),
  r("POST", "/api/v1/admin/settings", "admin", "Save one setting (secrets are encrypted at rest, reason required)"),
  r("POST", "/api/v1/admin/settings/test", "admin", "Test an integration connection (sandbox-simulated in this build)"),
  r("POST", "/api/v1/admin/setup", "admin", "Submit the first-run setup wizard payload (persists via setSetting to the Setting table, persisted: true)"),
  r("GET", "/api/v1/admin/staff", "admin", "List staff members with role catalogue (User/Role tables)"),
  r("POST", "/api/v1/admin/staff", "admin", "Invite a staff member (invite queued, no email sent; an Owner can never be created via the API)"),
  r("GET", "/api/v1/admin/audit-log", "admin", "List audit log entries with actor/action/entity/date filters (AuditLog table)"),
  r("POST", "/api/v1/admin/audit-log/export", "admin", "Export the audit log as a watermarked CSV string (reason required; the export itself is audited)"),
  r("GET", "/api/v1/admin/feature-flags", "admin", "List feature flags with enabled state (FeatureFlag table; seeded all OFF)"),
  r("PATCH", "/api/v1/admin/feature-flags", "admin", "Toggle a feature flag (reason required, audited; persists to the FeatureFlag table)"),
  r("GET", "/api/v1/admin/tracking", "admin", "Tracking configuration status (booleans + public ids only)"),
  r("GET", "/api/v1/admin/queues", "admin", "Queue monitor: configured queue catalogue (names, retry policies, concurrency, handlers from the jobs contracts) + live worker status probed from BullMQ over Redis (per-queue job counts + worker presence); liveCounts is null with an honest worker.reason when Redis is unreachable or unconfigured — null means unknown, not zero"),
  r("GET", "/api/v1/admin/checkout-fields", "admin", "Admin checkout-fields config API"),
  r("PUT", "/api/v1/admin/checkout-fields", "admin", "Admin checkout-fields config API"),
  r("POST", "/api/v1/admin/connectors/test", "admin", "ADV-25 part 2"),
  r("GET", "/api/v1/admin/custom-fields", "admin", "Custom-field definitions — admin (ADV-26 wiring, doc 23 wave 53)"),
  r("PUT", "/api/v1/admin/custom-fields", "admin", "Custom-field definitions — admin (ADV-26 wiring, doc 23 wave 53)"),
  r("GET", "/api/v1/admin/custom-fields/values", "admin", "Custom-field VALUES for one entity — admin (ADV-26 wiring, doc 23 wave 53). One route for all three wired entities"),
  r("PUT", "/api/v1/admin/custom-fields/values", "admin", "Custom-field VALUES for one entity — admin (ADV-26 wiring, doc 23 wave 53). One route for all three wired entities"),
  r("GET", "/api/v1/admin/roles", "admin", "Roles API — Wave 2B (doc 36 item A5b)"),
  r("PUT", "/api/v1/admin/roles/{id}", "admin", "Role permission edit — Wave 2B (doc 36 item A5b)"),
  r("GET", "/api/v1/admin/security/alerts", "admin", "Suspicious-login alerts (ADV-28) — newest first"),
  r("POST", "/api/v1/admin/security/alerts/acknowledge", "admin", "Acknowledge one suspicious-login alert (ADV-28) — marks it reviewed in the `security.login_alerts` Setting doc and returns the updated alert. RBAC: audit.manage (wave C; the list route stays audit.view). Unknown id -> 404"),
  r("GET", "/api/v1/admin/security/ip-rules", "admin", "Admin security API"),
  r("PUT", "/api/v1/admin/security/ip-rules", "admin", "Admin security API"),
  r("GET", "/api/v1/admin/security/sessions", "admin", "Active staff sessions — the list behind the /admin/security \"সক্রিয় স্টাফ সেশন\" card (ADV-28 core)"),
  r("POST", "/api/v1/admin/security/sessions/revoke", "admin", "Revoke ONE active staff session (ADV-28 core) — the action behind the /admin/security sessions card. Revoking is a soft state change (revokedAt = now); validateSessionToken already refuses revoked rows"),
  r("GET", "/api/v1/admin/settings/templates", "admin", "Admin template-designer API"),
  r("PUT", "/api/v1/admin/settings/templates", "admin", "Admin template-designer API"),
  r("DELETE", "/api/v1/admin/settings/templates", "admin", "Admin template-designer API"),
  r("GET", "/api/v1/admin/settings/templates/preview", "admin", "Template-designer invoice preview Renders the invoice template against the MOST RECENT real order, through the exact read model the PDF uses (buildInvoiceData), so the preview shows the saved template overrides on real data"),
  r("POST", "/api/v1/admin/staff/{id}/resend-invite", "admin", "Resend a pending staff invite (staff.manage)"),
  r("POST", "/api/v1/admin/staff/{id}/revoke-invite", "admin", "Revoke a pending staff invite (staff.manage)"),
  r("GET", "/api/v1/admin/team/attendance", "admin", "Attendance month grid (staff.view): per staff member, present days, total minutes, open sessions and a per-day breakdown"),
  r("POST", "/api/v1/admin/team/attendance/check-in", "admin", "Check the session user in (attendance); an already-open entry (today, or an overnight session from yesterday) is returned instead of duplicated"),
  r("POST", "/api/v1/admin/team/attendance/check-out", "admin", "Check the session user out, closing their open attendance entry; no open entry → 409 NO_OPEN_ENTRY"),
  r("GET", "/api/v1/admin/team/attendance/me", "admin", "(any signed-in staff) The caller's own attendance state for the dashboard card: today's state (not_checked_in | checked_in | done), today's entries + minutes, the open entry if any, and this month's summary"),
  r("GET", "/api/v1/admin/team/chat", "admin", "Team chat (ADV-27 remainder, doc 23 wave 53-3) — one general room"),
  r("POST", "/api/v1/admin/team/chat", "admin", "Team chat (ADV-27 remainder, doc 23 wave 53-3) — one general room"),
  r("GET", "/api/v1/admin/team/digest", "admin", "GET (staff.view) — ?date=yyyy-mm-dd (default today, Dhaka): the digest data + rendered bn/en text + the configured recipients"),
  r("POST", "/api/v1/admin/team/digest", "admin", "Send the daily digest for a date (default today, Dhaka) to the configured recipients (staff.manage; delivery is queued, not sent inline)"),
  r("PUT", "/api/v1/admin/team/digest/recipients", "admin", "(staff.manage) Replace the daily-digest recipient list (Setting doc team.digest.recipients). Emails are validated, lowercased and deduped server-side; an empty list is allowed (digest sends then honestly report no_recipients)"),
  r("GET", "/api/v1/admin/team/shifts", "admin", "GET (staff.view) — all shifts + the staff directory (for the POST (staff.manage) — create a shift {name, startHHMM, endHHMM, userIds}. Unknown staff ids are rejected"),
  r("POST", "/api/v1/admin/team/shifts", "admin", "GET (staff.view) — all shifts + the staff directory (for the POST (staff.manage) — create a shift {name, startHHMM, endHHMM, userIds}. Unknown staff ids are rejected"),
  r("PATCH", "/api/v1/admin/team/shifts/{id}", "admin", "PATCH (staff.manage) — replace a shift's fields"),
  r("DELETE", "/api/v1/admin/team/shifts/{id}", "admin", "Delete a shift (staff.manage)"),
  r("GET", "/api/v1/admin/team/targets", "admin", "Monthly staff targets with real per-staff progress (staff.view)"),
  r("PUT", "/api/v1/admin/team/targets", "admin", "Set the monthly staff targets (staff.manage)"),
  r("GET", "/api/v1/admin/themes", "admin", "Admin Themes API"),
  r("POST", "/api/v1/admin/themes", "admin", "Admin Themes API"),
  r("POST", "/api/v1/admin/themes/preview", "admin", "Admin Theme preview API"),
  r("DELETE", "/api/v1/admin/themes/preview", "admin", "Admin Theme preview API"),
  r("PATCH", "/api/v1/admin/themes/{id}", "admin", "Admin Theme detail API"),
  r("DELETE", "/api/v1/admin/themes/{id}", "admin", "Admin Theme detail API"),
  r("GET", "/api/v1/admin/themes/{id}/options", "admin", "Admin Theme options API"),
  r("PUT", "/api/v1/admin/themes/{id}/options", "admin", "Admin Theme options API"),
  r("POST", "/api/v1/admin/themes/{id}/store-default", "admin", "Admin Theme store-default API"),
  r("DELETE", "/api/v1/admin/themes/{id}/store-default", "admin", "Admin Theme store-default API"),

  // ---- Admin: BD tools -----------------------------------------------
  r("POST", "/api/v1/admin/bd/address-parse", "admin", "Parse free-text Bangla/Banglish address into division/district/upazila"),
  r("POST", "/api/v1/admin/bd/sms-verify", "admin", "Parse a bKash/Nagad merchant SMS and match it for payment verification"),
  r("POST", "/api/v1/admin/bd/sms-ingest", "admin", "Ingest a merchant SMS (single or batch of 50) and propose an order match for staff review — never marks paid"),
  r("GET", "/api/v1/admin/bd/sms-ingest", "admin", "List SMS ingestion records (masked phones only; raw body never stored)"),
  r("GET", "/api/v1/admin/bd/payment-links", "admin", "List payment links (no token or hash is returned)"),
  r("POST", "/api/v1/admin/bd/payment-links", "admin", "Create a payment link (plain URL returned once, hash stored)"),
  r("GET", "/api/v1/admin/bd/cash-closing", "admin", "List daily cash closings"),
  r("POST", "/api/v1/admin/bd/cash-closing", "admin", "Record a daily cash closing (mismatches flagged, never auto-corrected)"),
  r("POST", "/api/v1/admin/bd/courier-reconciliation", "admin", "Reconcile expected courier settlements against an invoice"),
  r("POST", "/api/v1/admin/bd/courier-assignment", "admin", "Rank couriers for an order and recommend an assignment (hard filters then weighted scoring with a per-rule trace; pure engine over caller-supplied stats or the labelled sample stats table)"),
  r("POST", "/api/v1/admin/bd/courier-invoice/import", "admin", "Import a courier invoice CSV (taka strings converted to integer poisha by string parsing), validate per row with no silent drops, and reconcile it against expected shipments"),
  r("GET", "/api/v1/admin/bd/courier-invoice", "admin", "List courier invoice import runs, disputes and dispute adjustments (demo store)"),
  r("POST", "/api/v1/admin/bd/courier-invoice/disputes", "admin", "Create a dispute from a disputed reconciliation row (reason required; amounts are never edited)"),
  r("PATCH", "/api/v1/admin/bd/courier-invoice/disputes/{id}", "admin", "Transition a courier invoice dispute (evidence/submit/accept/reject/close); an accepted dispute may record a separate adjustment"),
  r("GET", "/api/v1/admin/bd/devices", "admin", "SMS forwarder device tokens — wave 58 server companion"),
  r("POST", "/api/v1/admin/bd/devices", "admin", "SMS forwarder device tokens — wave 58 server companion"),
  r("POST", "/api/v1/admin/bd/devices/{id}/revoke", "admin", "Revoke one SMS forwarder device token — wave 58 server companion"),
  r("POST", "/api/v1/admin/bd/phone-fraud-check", "admin", "Phone fraud check: own-store history + blacklist/whitelist + real Steadfast/Pathao API history when configured (unavailable sources labelled, never fabricated); full phone only with customers.view_full_phone, audited (orders.view or customers.view)"),

  // ---- Admin: automation / fraud -------------------------------------
  r("GET", "/api/v1/admin/automation", "admin", "List automation rules"),
  r("POST", "/api/v1/admin/automation", "admin", "Create an automation rule"),
  r("GET", "/api/v1/admin/automation/{id}", "admin", "Automation rule detail"),
  r("PATCH", "/api/v1/admin/automation/{id}", "admin", "Update or enable/disable an automation rule"),
  r("DELETE", "/api/v1/admin/automation/{id}", "admin", "Delete an automation rule"),
  r("POST", "/api/v1/admin/automation/dry-run", "admin", "Evaluate a rule against a sample event (nothing applied or persisted)"),
  r("GET", "/api/v1/admin/automation/runs", "admin", "List automation run logs"),
  r("POST", "/api/v1/admin/automation/runs", "admin", "Dispatch an event to all stored rules and log the runs"),
  r("GET", "/api/v1/admin/fraud-rules", "admin", "List fraud list entries (blacklist/whitelist, phones masked)"),
  r("POST", "/api/v1/admin/fraud-rules", "admin", "Add a fraud list entry"),
  r("DELETE", "/api/v1/admin/fraud-rules/{id}", "admin", "Remove a fraud list entry"),
  r("POST", "/api/v1/admin/fraud-rules/score", "admin", "Score an order input for fraud risk (0-100, no order is blocked by this call)"),

  // ---- Admin: AI / analytics -----------------------------------------
  r("POST", "/api/v1/admin/ai/describe", "admin", "Generate product description + SEO + image alt (template fallback, labelled)"),
  r("POST", "/api/v1/admin/ai/classify", "admin", "Classify text sentiment/spam (keyword fallback, labelled)"),
  r("POST", "/api/v1/admin/ai/search", "admin", "Parse a natural-language command-bar query and answer from report aggregates"),
  r("GET", "/api/v1/admin/analytics", "admin", "Advanced analytics: RFM, unit economics, courier scores"),
  r("GET", "/api/v1/admin/analytics/districts", "admin", "District order heatmap data (ADV-8, doc 22): orders + net revenue per district over real order rows, with each district's share (bps) and relative intensity; cancelled orders excluded (reports.view, module.advanced_analytics)"),
  r("GET", "/api/v1/admin/analytics/staff-performance", "admin", "Staff Performance Analytics API"),

  // ---- Admin: add-on modules -----------------------------------------
  r("GET", "/api/v1/admin/advanced-orders", "admin", "Advanced orders overview (pre-orders, transfers)"),
  r("POST", "/api/v1/admin/advanced-orders", "admin", "Preview a warehouse split allocation (persists nothing)"),
  r("GET", "/api/v1/admin/advanced-orders/preorders", "admin", "List pre-orders with totals and dues"),
  r("POST", "/api/v1/admin/advanced-orders/preorders", "admin", "Create a pre-order with deposit validation"),
  r("GET", "/api/v1/admin/b2b", "admin", "B2B overview (phones masked; module.b2b + b2b.view)"),
  r("GET", "/api/v1/admin/b2b/customers", "admin", "List B2B customers + order-derived credit state, phones masked; ?status= filter (b2b.view)"),
  r("POST", "/api/v1/admin/b2b/customers", "admin", "Create a B2B customer { businessName, phone (normalized +8801…), creditLimitPoisha?, paymentTermsDays?, status? } (b2b.manage, audited); legacy { customerId, orderTotalPoisha } shape still runs a credit check (b2b.view)"),
  r("PATCH", "/api/v1/admin/b2b/customers", "admin", "Edit a B2B customer / approval transition { customerId, …fields, to? } — credit-limit and terms changes need a reason (b2b.manage, audited)"),
  r("GET", "/api/v1/admin/b2b/customers/{id}/payments", "admin", "Account outstanding (order-derived) + due orders oldest-first + available credit (b2b.view)"),
  r("POST", "/api/v1/admin/b2b/customers/{id}/payments", "admin", "Record a due payment { amountPoisha, method, reason, idempotencyKey? } — allocates oldest-due-first, overpayment rejected (b2b.manage, audited)"),
  r("GET", "/api/v1/admin/b2b/aging", "admin", "Aging report: per-customer outstanding bucketed by days past each order's due date + totals (b2b.view)"),
  r("GET", "/api/v1/admin/b2b/quotations", "admin", "List quotations with source (BUYER_RFQ/staff) + effective status (b2b.view)"),
  r("POST", "/api/v1/admin/b2b/quotations", "admin", "Create a staff quotation for an APPROVED customer (b2b.manage, audited)"),
  r("PATCH", "/api/v1/admin/b2b/quotations", "admin", "One staff operation: transition DRAFT→SENT/REJECTED/EXPIRED or SENT→DRAFT recall, re-price lines (DRAFT only), or extend validUntil (b2b.manage, audited). ACCEPTED is buyer-only and CONVERTED is convert-endpoint-only — both refused"),
  r("GET", "/api/v1/admin/b2b/quotations/variant-search", "admin", "Variant picker search for staff quotations/tiers (b2b.view)"),
  r("GET", "/api/v1/admin/vendors", "admin", "List vendors (phones masked)"),
  r("POST", "/api/v1/admin/vendors", "admin", "Create a vendor (starts PENDING)"),
  r("GET", "/api/v1/admin/vendors/{id}", "admin", "Vendor detail with products"),
  r("PATCH", "/api/v1/admin/vendors/{id}", "admin", "Update vendor status or decide a product approval"),
  r("GET", "/api/v1/admin/vendors/{id}/payout", "admin", "Vendor payout summary (commission net of refunds)"),
  r("GET", "/api/v1/admin/riders", "admin", "List own riders with load and performance"),
  r("POST", "/api/v1/admin/riders", "admin", "Create a rider"),
  r("GET", "/api/v1/admin/riders/{id}", "admin", "Rider detail with COD lines"),
  r("PATCH", "/api/v1/admin/riders/{id}", "admin", "Update rider status"),
  r("POST", "/api/v1/admin/riders/assign", "admin", "Auto-assign a delivery to the best available rider"),
  r("GET", "/api/v1/admin/riders/deliveries", "admin", "List rider deliveries"),
  r("PATCH", "/api/v1/admin/riders/deliveries", "admin", "Transition a delivery (proof required; OTP hashed immediately) or record a COD handover"),
  r("GET", "/api/v1/admin/resellers", "admin", "List resellers"),
  r("POST", "/api/v1/admin/resellers", "admin", "Create a reseller"),
  r("POST", "/api/v1/admin/resellers/withdrawals", "admin", "Request or review a reseller wallet withdrawal"),
  r("GET", "/api/v1/admin/call-center", "admin", "Call-center queue"),
  r("POST", "/api/v1/admin/call-center", "admin", "Enqueue a call task"),
  r("POST", "/api/v1/admin/call-center/claim", "admin", "Claim the next call task (or a specific task) for the session agent"),
  r("GET", "/api/v1/admin/call-center/outcome", "admin", "List call outcomes"),
  r("POST", "/api/v1/admin/call-center/outcome", "admin", "Record a call outcome / schedule a callback"),
  r("GET", "/api/v1/admin/inbox", "admin", "Unified F-commerce inbox conversations (list + ?conversationId= detail/thread). RBAC: customers.view — same read gate as the /admin/inbox page and sidebar nav (W1 unify) — plus the module.f_commerce flag (OFF -> 403 FEATURE_LOCKED). Phone masked unless customers.view_full_phone"),
  r("POST", "/api/v1/admin/inbox/draft", "admin", "Convert an inbox conversation into an order draft. RBAC: orders.create (not customers.*) because it prepares a real order for staff confirmation; module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("GET", "/api/v1/admin/contact-messages", "admin", "List contact-form submissions (newest first; phone masked without customers.view_full_phone)"),
  r("GET", "/api/v1/admin/newsletter/subscribers", "admin", "List newsletter subscribers (newest first, with totals)"),
  r("GET", "/api/v1/admin/modules", "admin", "Module catalogue with per-pack enabled state"),
  r("POST", "/api/v1/admin/modules", "admin", "Validate and save a business-pack configuration"),
  r("GET", "/api/v1/admin/modules/erp-journal", "admin", "List ERP journal entries"),
  r("POST", "/api/v1/admin/modules/erp-journal", "admin", "Post an ERP journal entry (unbalanced entries rejected)"),
  r("POST", "/api/v1/admin/advanced-orders/execute-split", "admin", "Execute a split plan (wave 3D, doc 36 item A12): each posted warehouse group becomes one persisted split Shipment for the order (shipments.book)"),
  r("POST", "/api/v1/admin/advanced-orders/record-payment", "admin", "Record a partial payment against an order (wave 3D, doc 36 A12): positive integer poisha, never above the outstanding due, duplicate method+reference refused; audited"),
  r("GET", "/api/v1/admin/b2b/groups", "admin", "B2B group pricing doc + assignment/override pickers (b2b.view; module.b2b only — portal flag not required)"),
  r("PUT", "/api/v1/admin/b2b/groups", "admin", "Replace the group-pricing doc { groups, reason } — total validation, audited (b2b.manage)"),
  r("GET", "/api/v1/admin/b2b/tiers", "admin", "B2B quantity-tier doc + tiered-variant metadata (b2b.view)"),
  r("PUT", "/api/v1/admin/b2b/tiers", "admin", "Replace the quantity-tier doc { tiers, reason } — total validation, audited (b2b.manage)"),
  r("POST", "/api/v1/admin/b2b/quotations/{id}/convert", "admin", "Convert an ACCEPTED quotation to a real credit order (b2b.manage) — race-safe credit check; ACCEPTED past validUntil+7d grace refused QUOTATION_EXPIRED"),
  r("GET", "/api/v1/admin/bookings", "admin", "List service bookings for the admin bookings board (orders.view, module.services flag)"),
  r("PATCH", "/api/v1/admin/bookings/{id}", "admin", "Advance/update a service booking (orders.edit, module.services flag)"),
  r("GET", "/api/v1/admin/boxes/config", "admin", "Admin subscription-boxes config API"),
  r("PUT", "/api/v1/admin/boxes/config", "admin", "Admin subscription-boxes config API"),
  r("GET", "/api/v1/admin/boxes/contents", "admin", "Get the configured subscription-box cycle contents (box variants with their configured contents)"),
  r("PUT", "/api/v1/admin/boxes/contents", "admin", "Replace the subscription-box cycle contents configuration"),
  r("POST", "/api/v1/admin/boxes/notify", "admin", "Send upcoming cycle notification to subscribers"),
  r("GET", "/api/v1/admin/boxes/subscriptions", "admin", "List subscription-box subscriptions (staff view)"),
  r("POST", "/api/v1/admin/boxes/sweep", "admin", "Manual trigger for subscription box generation"),
  r("GET", "/api/v1/admin/boxes/variants", "admin", "Search real product variants for subscription-box contents configuration"),
  r("GET", "/api/v1/admin/call-center/qa", "admin", "Call QA sampling — C3. GET returns completed call logs newest-first (every recorded outcome is a completed call) for supervisor review: task source, agent, outcome, disposition, note"),
  r("PATCH", "/api/v1/admin/call-center/qa/{logId}", "admin", "Call QA scoring — C3. PATCH { qaScore 0..5, qaComment? } stamps a supervisor's QA score onto one call log (CallLogEntry.qaScore / qaComment, written directly — scoring is a review action, not part of the outcome state machine)"),
  r("GET", "/api/v1/admin/call-center/reports", "admin", "Call-center reports — C5. RBAC: orders.view (same as the queue route)"),
  r("GET", "/api/v1/admin/call-center/reports/export", "admin", "Call-center report export — C5. Mirrors the audit-log export pattern: a reason is MANDATORY, the CSV carries a watermark header (exported-by, exported-at Asia/Dhaka, reason, range)"),
  r("GET", "/api/v1/admin/call-center/scripts", "admin", "Call-center scripts — C3. Per-source scripts live as versioned JSON docs in the Setting store (src/callcenter/scripts-store.ts), the CMS site-content pattern"),
  r("PUT", "/api/v1/admin/call-center/scripts", "admin", "Call-center scripts — C3. Per-source scripts live as versioned JSON docs in the Setting store (src/callcenter/scripts-store.ts), the CMS site-content pattern"),
  r("GET", "/api/v1/admin/call-center/supervisor", "admin", "Call-center SUPERVISOR board — C2. Whole-board aggregates (counts by status/source, oldest queued age, per-agent load, due callbacks, SLA breaches) from src/callcenter/supervisor-store.ts"),
  r("POST", "/api/v1/admin/call-center/supervisor/actions", "admin", "Call-center SUPERVISOR actions — C2. POST one of: { action: \"reassign\", taskId, agentId } -> move a QUEUED/IN_CALL task to another agent { action: \"release\", taskId } -> back to the unassigned QUEUED pool { action: \"force-close\", taskId"),
  r("GET", "/api/v1/admin/call-center/tasks/{id}/context", "admin", "Customer 360 for one call task: the task view plus (for order-linked tasks) the full order; full-phone access is audited (orders.view)"),
  r("GET", "/api/v1/admin/courses/config", "admin", "Admin courses config API"),
  r("PUT", "/api/v1/admin/courses/config", "admin", "Admin courses config API"),
  r("GET", "/api/v1/admin/courses/contents", "admin", "Admin course content API"),
  r("PUT", "/api/v1/admin/courses/contents", "admin", "Admin course content API"),
  r("GET", "/api/v1/admin/downloads", "admin", "Admin download re-issue queue"),
  r("GET", "/api/v1/admin/downloads/lookup", "admin", "Admin download grant lookup"),
  r("POST", "/api/v1/admin/downloads/{id}/approve", "admin", "(doc 18, F3) — approve a download re-issue request (products.edit). Mints a NEW grant for the same file/order, revokes the OLD grant (both redemption paths refuse revoked grants) and records the link on the request"),
  r("POST", "/api/v1/admin/downloads/{id}/reject", "admin", "(doc 18, F3) — reject a download re-issue request (products.edit). A reason (note) is REQUIRED: the customer sees the request as rejected, and the reason is what staff tell them why"),
  r("GET", "/api/v1/admin/imports/feeds", "admin", "ADV-25 feed summary for the admin import/export page: the public feed URLs and how many products / items each currently carries (one shared eligibility"),
  r("POST", "/api/v1/admin/imports/orders/confirm", "admin", "ADV-25. Re-maps and re-validates the uploaded file server-side (client row data is never trusted), then creates each ready order via"),
  r("POST", "/api/v1/admin/imports/orders/preview", "admin", "ADV-25 dry run for WooCommerce / Shopify order CSV exports. Groups the export's row-per-item layout back into orders and validates each against"),
  r("POST", "/api/v1/admin/imports/products/preview", "admin", "ADV-25 dry run for WooCommerce / Shopify / Daraz product CSV exports. Maps the file onto the EXISTING catalog import pipeline and reports in source"),
  r("GET", "/api/v1/admin/inbox/conversations/{id}/bot-draft", "admin", "Bot draft for one conversation — F-commerce order bot v1 (doc 22 ADV-6 part 3, src/inbox/bot.ts). RBAC: orders.create, mirroring the sibling inbox draft route, because the draft prepares a real order; module.f_commerce OFF -> 403 FEATURE_LOCKED, bot setting OFF -> 403 BOT_DISABLED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/bot-draft", "admin", "Bot draft for one conversation — F-commerce order bot v1 (doc 22 ADV-6 part 3, src/inbox/bot.ts). RBAC: orders.create, mirroring the sibling inbox draft route, because the draft prepares a real order; module.f_commerce OFF -> 403 FEATURE_LOCKED, bot setting OFF -> 403 BOT_DISABLED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/bot-draft/confirm", "admin", "Staff one-tap confirm of a conversation's bot draft — F-commerce order bot v1 (doc 22 ADV-6 part 3). RBAC: orders.create because confirm creates a real order; module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/bot-draft/dismiss", "admin", "Dismiss a conversation's bot draft — F-commerce order bot v1 (doc 22 ADV-6 part 3). RBAC: orders.create, mirroring the bot-draft routes it belongs to; module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/convert-to-order", "admin", "Inbox conversation -> REAL order — doc 17 batch O4 (wave 22). RBAC: orders.create because it creates a real order; module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/mark-read", "admin", "Mark an inbox conversation read — W0-E (doc 21 G3-10). Guard mirrors the sibling inbox list/detail route exactly: RBAC customers.view + the module.f_commerce feature flag (OFF -> 403 FEATURE_LOCKED)"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/product-card", "admin", "Send a product-card message in an inbox conversation (persisted in the thread; dispatched through the Meta API when the channel is live). RBAC: customers.edit (a customer-facing write); module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/reply", "admin", "Staff reply on an inbox conversation — doc 22 ADV-6 part 2. RBAC: customers.edit (sending to a customer is a write). module.f_commerce OFF -> 403 FEATURE_LOCKED, never queued/fake-sent; unconfigured channel -> honest queued outcome; provider failure -> 502, nothing persisted as sent"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/comment-reply", "admin", "FB comment private/public reply. RBAC customers.edit + module.f_commerce; honest provider errors, persist only on success"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/comment-moderate", "admin", "FB comment hide/unhide/delete. RBAC customers.edit + flag"),
  r("GET", "/api/v1/admin/inbox/templates", "admin", "WhatsApp template registry + due follow-ups. RBAC customers.view + flag"),
  r("POST", "/api/v1/admin/inbox/templates", "admin", "Sync/create WhatsApp templates via Graph. RBAC customers.edit + flag; approval is Meta's"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/send-template", "admin", "Send approved WhatsApp template (outside 24h). RBAC customers.edit + flag"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/payment-link", "admin", "Create payment link for an order and send in conversation; honest not_sent + copyText outside window. RBAC customers.edit + flag"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/follow-up", "admin", "Set/clear/send follow-up nudge respecting 24h/template rules. RBAC customers.edit + flag"),
  r("GET", "/api/v1/admin/inbox/quick-replies", "admin", "Editable quick replies, delivery placeholders resolved from shipping settings. RBAC customers.view + flag"),
  r("POST", "/api/v1/admin/inbox/quick-replies", "admin", "Quick reply CRUD. RBAC customers.edit + flag"),
  r("GET", "/api/v1/admin/inbox/auto-reply-rules", "admin", "Auto-reply rules (welcome/away/keyword). RBAC customers.view + flag"),
  r("POST", "/api/v1/admin/inbox/auto-reply-rules", "admin", "Auto-reply rule CRUD. RBAC customers.edit + flag; master setting default OFF"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/send-image", "admin", "Send image (public https) in conversation. RBAC customers.edit + flag"),
  r("GET", "/api/v1/admin/inbox/catalog-search", "admin", "Catalog variant picker search. RBAC customers.view + flag"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/link-customer", "admin", "Link conversation to customer by id/phone (masked response). RBAC customers.edit + flag"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/tags", "admin", "Conversation tags replace/add/remove. RBAC customers.edit + flag"),
  r("GET", "/api/v1/admin/inbox/health", "admin", "Channel token health (no secrets). RBAC customers.view; flag reported not gating"),
  r("POST", "/api/v1/admin/integrations/meta-test", "admin", "Real Meta token validation per channel. RBAC settings.edit+settings.integrations"),
  r("POST", "/api/v1/admin/inbox/conversations/{id}/status", "admin", "Update an inbox conversation: status (OPEN/PENDING/RESOLVED) and/or the assigned staff member. RBAC: customers.edit (mutation); module.f_commerce OFF -> 403 FEATURE_LOCKED"),
  r("GET", "/api/v1/admin/kitchen/tickets", "admin", "KDS board read (ADV-23, wave 56)"),
  r("PATCH", "/api/v1/admin/kitchen/tickets/{id}", "admin", "Advance a kitchen (KDS) ticket (orders.edit, module.restaurant flag)"),
  r("POST", "/api/v1/admin/modules/erp-exports/quickbooks", "admin", "QuickBooks journal CSV export (ADV-11 remainder): POSTED journal entries in a business-date range, one CSV row per journal line in the QuickBooks Online journal-import shape (Date MM/DD/YYYY, JournalNo, Account, Debit, Credit, Memo"),
  r("POST", "/api/v1/admin/modules/erp-exports/tally", "admin", "Tally import XML export (ADV-11 remainder): POSTED journal entries in a business-date range, as Tally \"Journal\" vouchers"),
  r("GET", "/api/v1/admin/modules/erp-payroll", "admin", "ERP payroll-lite — ADV-11 remainder. RBAC: reports.accounting (the ERP sibling routes' permission). Everything sits behind the module.erp_lite flag: OFF -> 403 FEATURE_LOCKED (gift-cards pattern)"),
  r("PUT", "/api/v1/admin/modules/erp-payroll", "admin", "Save ERP payroll salary configuration (reports.accounting, module.erp_lite)"),
  r("POST", "/api/v1/admin/modules/erp-payroll/runs", "admin", "Create a payroll run for one month (ADV-11 remainder). The run snapshots the CURRENT salary config for ACTIVE staff whose config is effective on or before the month"),
  r("POST", "/api/v1/admin/modules/erp-payroll/runs/finalize", "admin", "Finalize a payroll run (ADV-11 remainder): flips the run to FINALIZED and posts ONE journal entry through the ERP auto-posting machinery (Dr 5300 Salary gross / Cr 1010 Bank net / Cr 2000 AP deductions withheld"),
  r("GET", "/api/v1/admin/modules/erp-period", "admin", "ERP Period Lock / Unlock API"),
  r("POST", "/api/v1/admin/modules/erp-period", "admin", "ERP Period Lock / Unlock API"),
  r("GET", "/api/v1/admin/pharmacy/rx-queue", "admin", "Orders waiting for a prescription decision (latest rx state PENDING), oldest first, each with its recorded prescription + Rx line items"),
  r("POST", "/api/v1/admin/pharmacy/rx-queue/{orderId}", "admin", "The pharmacist's decision (ADV-22). Body: { decision: \"APPROVED\" | \"REJECTED\", note: string (required — a decision without a recorded reason is"),
  r("GET", "/api/v1/admin/pod/config", "admin", "Admin print-on-demand config API"),
  r("PUT", "/api/v1/admin/pod/config", "admin", "Admin print-on-demand config API"),
  r("GET", "/api/v1/admin/pod/queue", "admin", "Print queue"),
  r("POST", "/api/v1/admin/pod/queue", "admin", "Print queue"),
  r("POST", "/api/v1/admin/preorders/{id}/fulfil", "admin", "PreOrder -> real order fulfilment — doc 17 batch O9-1"),
  r("GET", "/api/v1/admin/presence", "admin", "Staff presence (ADV-27 remainder, doc 23 wave 53-4)"),
  r("POST", "/api/v1/admin/presence", "admin", "Staff presence (ADV-27 remainder, doc 23 wave 53-4)"),
  r("GET", "/api/v1/admin/remittances", "admin", "Admin COD remittances"),
  r("POST", "/api/v1/admin/remittances", "admin", "Admin COD remittances"),
  r("GET", "/api/v1/admin/remittances/{id}", "admin", "Admin COD remittance detail (payments.view): the batch plus its covered collections (order, masked phone, collection date, expected per row)"),
  r("POST", "/api/v1/admin/remittances/{id}/close", "admin", "Close a remittance batch (payments.remit; audited in the service). Only from RECEIVED; a batch with a non-zero variance requires a note (here or already stored at receive time) — the discrepancy is written down, never absorbed"),
  r("POST", "/api/v1/admin/remittances/{id}/receive", "admin", "Record a remittance receipt (payments.remit; audited in the service). Body: { receivedPoisha, feePoisha, note? } — the service computes and stores the variance (expected − received − fee) and flips OPEN → RECEIVED"),
  r("GET", "/api/v1/admin/rental/config", "admin", "Admin rental config API"),
  r("PUT", "/api/v1/admin/rental/config", "admin", "Admin rental config API"),
  r("GET", "/api/v1/admin/rentals", "admin", "List rentals for the rentals board (ADV-23)"),
  r("PATCH", "/api/v1/admin/rentals/{id}", "admin", "Advance a rental booking (ADV-23)"),
  r("GET", "/api/v1/admin/resellers/payouts", "admin", "Reseller payout requests — admin side (ADV-12)"),
  r("POST", "/api/v1/admin/resellers/payouts", "admin", "Reseller payout requests — admin side (ADV-12)"),
  r("POST", "/api/v1/admin/resellers/revoke-sessions", "admin", "Revoke ALL reseller portal sessions — doc 23 wave 54-7"),
  r("GET", "/api/v1/admin/restaurant/config", "admin", "Admin restaurant config API"),
  r("PUT", "/api/v1/admin/restaurant/config", "admin", "Admin restaurant config API"),
  r("GET", "/api/v1/admin/reviews", "admin", "List the review moderation queue"),
  r("PATCH", "/api/v1/admin/reviews/{id}", "admin", "Moderate one review: approve / reject / re-pend"),
  r("POST", "/api/v1/admin/riders/deliveries/{id}/reassign", "admin", "Rider Delivery Reassign API"),
  r("GET", "/api/v1/admin/services/config", "admin", "Admin services config API"),
  r("PUT", "/api/v1/admin/services/config", "admin", "Admin services config API"),
  r("GET", "/api/v1/admin/sourcing/calculations", "admin", "List saved landed-cost calculations, newest first (persisted in the sourcing.calculations Setting doc; products.create, module.sourcing)"),
  r("POST", "/api/v1/admin/sourcing/calculations", "admin", "Run the landed-cost calculator server-side from the posted inputs and persist the computed breakdown (a client-supplied breakdown is never trusted)"),
  r("DELETE", "/api/v1/admin/sourcing/calculations", "admin", "Delete one saved landed-cost calculation (?id=<calculationId>)"),
  r("POST", "/api/v1/admin/sourcing/create", "admin", "Create a product from an edited sourcing preview (the same create contract as POST /admin/products; status is forced to DRAFT — an imported product is never published directly)"),
  r("POST", "/api/v1/admin/sourcing/preview", "admin", "Preview a sourcing import: fetches the merchant-pasted product URL and extracts a draft (title/description/images/price + currency) via JSON-LD, then OpenGraph, then tag fallbacks; nothing is saved (module.sourcing, products.create)"),
  r("GET", "/api/v1/admin/subscriptions", "admin", "Staff list of customer subscriptions (ADV-18 remainder), guarded by orders.view. Customer phones are masked through phoneForViewer like every other admin"),
  r("GET", "/api/v1/admin/support/canned-replies", "admin", "List the canned-reply library behind the ticket reply box's insert picker (ADV-16)"),
  r("PUT", "/api/v1/admin/support/canned-replies", "admin", "Replace the canned-reply library (ADV-16)"),
  r("GET", "/api/v1/admin/support/kb-articles", "admin", "List the knowledge-base article library behind the public /kb pages (ADV-16)"),
  r("PUT", "/api/v1/admin/support/kb-articles", "admin", "Replace the knowledge-base article library (ADV-16)"),
  r("GET", "/api/v1/admin/tickets", "admin", "Support ticket queue"),
  r("GET", "/api/v1/admin/tickets/{id}", "admin", "Full thread for staff"),
  r("PATCH", "/api/v1/admin/tickets/{id}", "admin", "Update a support ticket (staff: status / assignment)"),
  r("POST", "/api/v1/admin/tickets/{id}/reply", "admin", "Staff reply on a support ticket"),
  r("GET", "/api/v1/admin/vendors/payouts", "admin", "Vendor payout requests — admin side (schema wave 2), mirroring the reseller admin payouts route (ADV-12)"),
  r("POST", "/api/v1/admin/vendors/payouts", "admin", "Vendor payout requests — admin side (schema wave 2), mirroring the reseller admin payouts route (ADV-12)"),
  r("POST", "/api/v1/admin/vendors/revoke-sessions", "admin", "Revoke ALL vendor portal sessions — doc 23 wave 54-7"),
  r("GET", "/api/v1/admin/vendors/{id}/documents", "admin", "Vendor KYC documents — admin side (schema wave 2). METADATA ONLY: staff record documents the store received out-of-band (kind + file name) and verify / reject them; the vendor sees the records in their portal"),
  r("POST", "/api/v1/admin/vendors/{id}/documents", "admin", "Vendor KYC documents — admin side (schema wave 2). METADATA ONLY: staff record documents the store received out-of-band (kind + file name) and verify / reject them; the vendor sees the records in their portal"),
  r("PATCH", "/api/v1/admin/vendors/{id}/documents", "admin", "Vendor KYC documents — admin side (schema wave 2). METADATA ONLY: staff record documents the store received out-of-band (kind + file name) and verify / reject them; the vendor sees the records in their portal"),
  r("GET", "/api/v1/admin/vendors/{id}/kyc", "admin", "Vendor KYC decisions — ADV-13. KYC state lives in the Setting-doc store (src/vendors/kyc-store.ts — the Vendor model has no KYC columns; see src/vendors/kyc.ts). GET: current record"),
  r("PATCH", "/api/v1/admin/vendors/{id}/kyc", "admin", "Vendor KYC decisions — ADV-13. KYC state lives in the Setting-doc store (src/vendors/kyc-store.ts — the Vendor model has no KYC columns; see src/vendors/kyc.ts). GET: current record"),
  r("POST", "/api/v1/admin/vendors/{id}/products", "admin", "Vendor product submission — creates a VendorProduct row in PENDING_REVIEW; the approval decision itself goes through the existing PATCH /vendors/[id] productApproval flow (state machine in src/vendors/service.ts)"),
  r("GET", "/api/v1/admin/vendors/{id}/refunds", "admin", "Vendor refund chargebacks — VendorRefund rows. A recorded refund reduces the vendor's net payout (see the payout route / summarizePayout); the reason is mandatory, mirroring the codebase's sensitive-action convention"),
  r("POST", "/api/v1/admin/vendors/{id}/refunds", "admin", "Vendor refund chargebacks — VendorRefund rows. A recorded refund reduces the vendor's net payout (see the payout route / summarizePayout); the reason is mandatory, mirroring the codebase's sensitive-action convention"),
  r("GET", "/api/v1/admin/warehouse/pick-lists", "admin", "List pick lists (orders.view, module.warehouse_ops)"),
  r("POST", "/api/v1/admin/warehouse/pick-lists", "admin", "Create a pick list from order ids (every order must be CONFIRMED and off any other OPEN pick list)"),
  r("GET", "/api/v1/admin/warehouse/pick-lists/{id}", "admin", "One pick list with its grouped lines and per-order pack checklists (orders.view, module.warehouse_ops)"),
  r("POST", "/api/v1/admin/warehouse/pick-lists/{id}/complete", "admin", "Mark a pick list DONE — a staff attestation only (orders.view, module.warehouse_ops)"),
  r("POST", "/api/v1/admin/warehouse/pick-lists/{id}/pack", "admin", "Tick/untick one packed line of a pick list (body: orderId, orderItemId, packed)"),
  r("GET", "/api/v1/admin/warehouse/queue", "admin", "(orders.view, module.warehouse_ops) The pick queue: CONFIRMED orders oldest-first, decorated with open-pick-list and packed-marker state, plus the ids confirmed today (Dhaka) for the \"আজকের সব কনফার্মড\" pick-list shortcut"),
  r("POST", "/api/v1/admin/warehouse/ship/handover", "admin", "(orders.view, module.warehouse_ops) Body: { shipmentId } — record that the parcel was handed to the courier. This writes ONE order timeline note labelled \"কুরিয়ারে হস্তান্তর (ম্যানুয়াল)\" and nothing more: it is a staff"),
  r("GET", "/api/v1/admin/warehouse/ship/resolve", "admin", "(orders.view, module.warehouse_ops) Resolves a scanned tracking code / shipment id / order number to its shipment + packed state (src/warehouse/ship-scan.ts). An unbooked order number resolves successfully as \"not_booked\" with"),
  r("GET", "/api/v1/admin/webhooks/api-keys", "admin", "Partner API keys — admin (ADV-26). Guard: settings.integrations"),
  r("POST", "/api/v1/admin/webhooks/api-keys", "admin", "Partner API keys — admin (ADV-26). Guard: settings.integrations"),
  r("POST", "/api/v1/admin/webhooks/api-keys/{id}/revoke", "admin", "Revoke a partner API key — admin (ADV-26). Immediate and final: authenticatePartnerKey refuses revoked keys on the next call"),
  r("GET", "/api/v1/admin/webhooks/deliveries", "admin", "Delivery log — admin (ADV-26). Read-only view over the durable WebhookDelivery rows: status filter + endpoint filter. A delivery shows SENT only when the target really answered 2xx"),
  r("POST", "/api/v1/admin/webhooks/deliveries/{id}/redeliver", "admin", "Manual redeliver — admin (ADV-26). Resets a FAILED/DEAD/PENDING delivery to PENDING with a fresh attempt budget, re-enqueues it, and attempts it in-process once (dual trigger, same as test ping)"),
  r("GET", "/api/v1/admin/webhooks/endpoints", "admin", "Webhook endpoints — admin (ADV-26)"),
  r("POST", "/api/v1/admin/webhooks/endpoints", "admin", "Webhook endpoints — admin (ADV-26)"),
  r("PATCH", "/api/v1/admin/webhooks/endpoints/{id}", "admin", "Webhook endpoint update / delete — admin (ADV-26)"),
  r("DELETE", "/api/v1/admin/webhooks/endpoints/{id}", "admin", "Webhook endpoint update / delete — admin (ADV-26)"),
  r("POST", "/api/v1/admin/webhooks/endpoints/{id}/test", "admin", "Send a test ping to a webhook endpoint: creates a webhook.test delivery, enqueues it for the worker and attempts it in-process once (ADV-26)"),

  // ---- Public --------------------------------------------------------
  r("GET", "/api/v1/public/products", "public", "List published products (cost fields stripped)"),
  r("GET", "/api/v1/public/products/{slug}", "public", "Product detail by slug"),
  r("GET", "/api/v1/public/categories", "public", "List categories"),
  r("POST", "/api/v1/public/orders", "public", "Create an order (server re-validates price and stock; idempotency key required; optional emi {bankId, months} with sslcommerz — server re-quotes on final total, invalid EMI selection is 422 EMI_* and no order is created)"),
  r("GET", "/api/v1/public/pay/{token}", "public", "Resolve a payment link by its plain token (hash lookup; view never contains the hash)"),
  r("POST", "/api/v1/public/pay/{token}", "public", "Start a sandbox payment for a payment link"),
  r("POST", "/api/v1/public/track", "public", "Track an order by order number + matching phone (generic error otherwise)"),
  r("POST", "/api/v1/public/track-events", "public", "Ingest a storefront tracking event (consent-gated, deduplicated by eventId)"),
  r("POST", "/api/v1/public/contact", "public", "Submit a contact-form message into the support inbox (rate limited 3/hour per phone+IP; status 'received' only — no email/SMS is sent)"),
  r("POST", "/api/v1/public/back-in-stock", "public", "Sign up for a back-in-stock SMS alert (BackInStockSignup table; duplicate signup is a no-op; no SMS sent here)"),
  x("POST", "/api/v1/public/payments/webhook", "public", "Payment gateway webhook callback", "Third-party callback: signature-verified machine endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/couriers/webhook", "public", "Courier webhook callback", "Third-party callback: signature-verified machine endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  r("POST", "/api/v1/public/marketing/ab-conversion", "public", "Record an A/B experiment conversion for an order (fired by the checkout confirmation; the variant is derived server-side from the visitor cookie — the client cannot claim a variant)"),
  r("GET", "/api/v1/public/marketing/emi-config", "public", "EMI configuration for client surfaces: legacy display config/breakdowns plus data.emi (real EMI, module.emi — banks, tenures, customer-facing rates/bearer, min; with ?total=<poisha>[&bank=<id>] server-priced plans + cheapest monthly)"),
  r("GET", "/api/v1/public/marketing/exit-intent", "public", "Public exit-intent config for the storefront popup. Returns data:null unless the module flag is on AND the popup is enabled; the coupon code is included only while the Coupon row genuinely validates (re-checked server-side per request"),
  r("POST", "/api/v1/public/marketing/spin", "public", "One server-decided spin"),
  r("GET", "/api/v1/public/payments/rocket/trx", "public", "Rocket manual payment — customer surface (ADV-4 remainder)"),
  r("POST", "/api/v1/public/payments/rocket/trx", "public", "Rocket manual payment — customer surface (ADV-4 remainder)"),
  r("GET", "/api/v1/public/payments/sandbox/{method}", "public", "Public sandbox checkout completion — doc 21 W0-C (G3-6)"),
  r("POST", "/api/v1/public/payments/sandbox/{method}", "public", "Public sandbox checkout completion — doc 21 W0-C (G3-6)"),

  // ---- Public: account -----------------------------------------------
  r("GET", "/api/v1/public/account/addresses", "public", "The logged-in customer's saved addresses (default first). These are rows of the existing Address model — the same ones checkout creates"),
  r("POST", "/api/v1/public/account/addresses", "public", "Add a saved address for the logged-in customer (the same Address rows checkout creates)"),
  r("DELETE", "/api/v1/public/account/addresses/{id}", "public", "Delete one of the logged-in customer's own addresses. An id belonging to another customer returns the same 404 as a non-existent id (no enumeration)"),
  r("GET", "/api/v1/public/account/api-tokens", "public", "Customer API tokens — management (the token-auth seam for the public account API; see src/customer-auth/api-tokens.ts)"),
  r("POST", "/api/v1/public/account/api-tokens", "public", "Customer API tokens — management (the token-auth seam for the public account API; see src/customer-auth/api-tokens.ts)"),
  r("POST", "/api/v1/public/account/api-tokens/{id}/revoke", "public", "Revoke one of the customer's own API tokens. Revocation bites on the very next request (validation reads the row directly; there is no"),
  r("GET", "/api/v1/public/account/auth/facebook/start", "public", "Begin Facebook sign-in (doc 22 ADV-15 remainder)"),
  r("GET", "/api/v1/public/account/auth/google/start", "public", "Begin Google sign-in (doc 22 ADV-15)"),
  r("POST", "/api/v1/public/account/auth/otp/request", "public", "Issue a login OTP (doc 22 ADV-15, spec §1: OTP-primary sign-in)"),
  r("POST", "/api/v1/public/account/auth/otp/verify", "public", "Complete OTP login (doc 22 ADV-15)"),
  r("GET", "/api/v1/public/account/b2b", "public", "The signed-in B2B buyer's company dashboard (ADV-14): approval status, trade license as recorded, credit limit, credit used (order-derived outstanding), oldest due date,"),
  r("POST", "/api/v1/public/account/b2b/bulk", "public", "Bulk order form submission (ADV-14 remainder): pasted or uploaded CSV rows of `sku,quantity` (variant SKUs). Every row is validated against the catalogue and"),
  r("GET", "/api/v1/public/account/b2b/orders", "public", "The buyer company's orders (the session customer's orders) with per-order payment/due state computed from real Payment / Refund rows. Quotation-converted"),
  r("GET", "/api/v1/public/account/b2b/products", "public", "The B2B portal price list: ACTIVE live catalogue variants priced for THIS buyer by the group-pricing resolver (override > group discount > catalogue,"),
  r("GET", "/api/v1/public/account/b2b/quotations", "public", "The buyer's own quotations (newest first) with lines, totals and effective status (a SENT/DRAFT quotation past validUntil reads as EXPIRED)"),
  r("GET", "/api/v1/public/account/b2b/quotations/{id}", "public", "One of the buyer's own quotations with full lines/totals. Another B2B account's quotation id answers 404 (ownership is part of the lookup)"),
  r("POST", "/api/v1/public/account/b2b/quotations/{id}/accept", "public", "The buyer accepts their SENT quotation. The portal flips SENT → ACCEPTED and then calls the wave-27 conversion service (src/orders/convert.ts)"),
  r("POST", "/api/v1/public/account/b2b/quotations/{id}/decline", "public", "The buyer declines their quotation: SENT → REJECTED (the model's declined state), enforced by the same transition table as the admin route"),
  r("POST", "/api/v1/public/account/b2b/rfq", "public", "The buyer submits a request for quotation (ADV-14 remainder). Creates a DRAFT Quotation (the codebase's unpriced/draft state) whose lines snapshot the buyer's"),
  r("GET", "/api/v1/public/account/data-export", "public", "The signed-in customer's full data export as a JSON file download (ADV-29)"),
  r("POST", "/api/v1/public/account/delete", "public", "Self-service account deletion, implemented as ANONYMISATION (ADV-29; the work itself and the per-table decisions live in src/privacy/anonymise.ts)"),
  r("GET", "/api/v1/public/account/downloads", "public", "The signed-in customer's digital downloads (doc 18, batch F3): every DownloadGrant on their orders with file/product names, expiry, downloads left and a"),
  r("POST", "/api/v1/public/account/downloads/{grantId}/access", "public", "The session-authorized download (doc 18, batch F3)"),
  r("POST", "/api/v1/public/account/downloads/{grantId}/reissue", "public", "Ask staff for a replacement download grant (doc 18, batch F3)"),
  r("POST", "/api/v1/public/account/login", "public", "Customer login (phone + password)"),
  r("POST", "/api/v1/public/account/logout", "public", "Revoke the current customer session (DB row) and clear the customer_session cookie. Idempotent: logging out with no/invalid session still succeeds"),
  r("GET", "/api/v1/public/account/me", "public", "The logged-in customer's public profile (id, name, phone + masked phone, email, member-since) plus their date of birth (schema wave 2) for the birthday-offer feature"),
  r("PATCH", "/api/v1/public/account/me", "public", "Update own name/email/date of birth (CRM W2, audited)"),
  r("POST", "/api/v1/public/account/me/phone/request", "public", "Request an OTP to a new phone for phone change/attach (CRM W2)"),
  r("POST", "/api/v1/public/account/me/phone/verify", "public", "Verify the new-phone OTP and change/attach the phone (CRM W2, other sessions revoked)"),
  r("GET", "/api/v1/public/account/orders", "public", "The logged-in customer's own orders, newest first, paginated. Because orders link to the Customer row by id, this includes orders placed as a GUEST"),
  r("GET", "/api/v1/public/account/orders/{id}/invoice.pdf", "public", "Download one of the logged-in customer's own order invoices as a PDF (ADV-29)"),
  r("POST", "/api/v1/public/account/orders/{id}/reorder", "public", "Buy-again resolution (plan 17 batch O2). The logged-in customer asks to reorder one of their OWN past orders: every line is re-resolved against the live"),
  r("GET", "/api/v1/public/account/orders/{id}/returns", "public", "Customer self-service returns"),
  r("POST", "/api/v1/public/account/orders/{id}/returns", "public", "Customer self-service returns"),
  r("GET", "/api/v1/public/account/preferences", "public", "The logged-in customer's saved account preferences (language / store theme / numerals), persisted in the Setting doc `customers.prefs.<customerId>`"),
  r("PUT", "/api/v1/public/account/preferences", "public", "The logged-in customer's saved account preferences (language / store theme / numerals), persisted in the Setting doc `customers.prefs.<customerId>`"),
  r("POST", "/api/v1/public/account/register", "public", "Create a customer account"),
  r("GET", "/api/v1/public/account/returns", "public", "The signed-in customer's own returns (doc 17 batch O7, part 2): statuses with bilingual labels + line summaries. This list is the customer-visible status surface —"),
  r("GET", "/api/v1/public/account/subscriptions", "public", "Customer subscriptions (ADV-18 remainder), gated by the module.subscriptions feature flag"),
  r("POST", "/api/v1/public/account/subscriptions", "public", "Create a customer subscription (ADV-18; module.subscriptions flag)"),
  r("PATCH", "/api/v1/public/account/subscriptions/{id}", "public", "Manage ONE of the signed-in customer's own subscriptions (ADV-18 remainder): pause / resume / cancel, change interval, change quantity"),
  r("GET", "/api/v1/public/account/tickets", "public", "The logged-in customer's support tickets (ADV-16b). GET lists ONLY the caller's own tickets; POST creates one (an optional orderId is verified against the caller's"),
  r("POST", "/api/v1/public/account/tickets", "public", "The logged-in customer's support tickets (ADV-16b). GET lists ONLY the caller's own tickets; POST creates one (an optional orderId is verified against the caller's"),
  r("GET", "/api/v1/public/account/tickets/{id}", "public", "One of the caller's own tickets with its full thread. Ownership is enforced inside the store query (id + customerId together), so another customer's"),
  r("POST", "/api/v1/public/account/tickets/{id}/reply", "public", "The ticket owner replies. The store re-checks ownership in the same flow (a foreign ticket → 404) and moves the ticket back to OPEN, reopening it if"),
  r("GET", "/api/v1/public/account/wishlist", "public", "The logged-in customer's server wishlist (WishlistItem rows, oldest first), each item with its product resolved LIVE from the catalog (prices are"),
  r("POST", "/api/v1/public/account/wishlist", "public", "Add a product to the logged-in customer's server wishlist (WishlistItem rows)"),
  r("DELETE", "/api/v1/public/account/wishlist", "public", "Remove a product from the logged-in customer's server wishlist"),

  // ---- Public: catalog & discovery -----------------------------------
  r("GET", "/api/v1/public/brands", "public", "Every non-deleted brand, empty brands included (productCount 0): { name, slug, productCount }. The /shop sidebar facet filters to productCount > 0; this route is the public contract for any other"),
  r("POST", "/api/v1/public/catalog/age-check", "public", "Age-gate check for age-restricted catalog access (ADV-29, doc 22)"),
  r("GET", "/api/v1/public/catalog/attribute-sets", "public", "The attribute-set library the shop's filter facets are built from, in its public shape only ({ key, labelBn, labelEn, values }): this is a filter"),
  r("GET", "/api/v1/public/experiments/hero", "public", "Client-side hero A/B resolution (Wave 46 ISR conversion). The homepage itself is now statically rendered, so the per-visitor experiment resolution"),
  r("GET", "/api/v1/public/geo", "public", "The Division › District › Upazila cascade tree for the checkout address form (doc 17 batch O2)"),
  r("GET", "/api/v1/public/products/{slug}/questions", "public", "ANSWERED questions only (the store enforces the visibility contract: PENDING and HIDDEN never leave the server on a public read). The payload is"),
  r("POST", "/api/v1/public/products/{slug}/questions", "public", "Ask a question about a product (born PENDING; becomes public only when staff answer it)"),
  r("GET", "/api/v1/public/products/{slug}/reviews", "public", "APPROVED reviews only, plus the aggregate the PDP header shows. The public view carries the author's NAME ONLY — Review.phone is verification data and is"),
  r("POST", "/api/v1/public/products/{slug}/reviews", "public", "Submit a product review (moderated; only APPROVED reviews are publicly shown, with the author's name only)"),
  r("GET", "/api/v1/public/products/{slug}/reviews/votes", "public", "Which of this product's APPROVED reviews the CURRENT viewer has already marked helpful. The PDP renders statically (ISR), so the pressed state"),
  r("POST", "/api/v1/public/reviews/{id}/helpful", "public", "Mark a review helpful"),
  r("GET", "/api/v1/public/settings", "public", "Public store settings for storefront surfaces (named fields such as store name and public support numbers, drawn from the public settings map)"),
  r("GET", "/api/v1/public/site-content", "public", "Storefront chrome content"),
  r("GET", "/api/v1/public/site-status", "public", "The public site-status probe"),
  r("GET", "/api/v1/public/social-proof/recent", "public", "The recent-orders ticker feed (doc 23 wave 60 / P11, honest social proof)"),
  r("GET", "/api/v1/themes", "public", "Public endpoint — returns all themes marked isActive in the catalog (the customer-picker list) plus, under `meta`, the store default theme so first-time visitors can be painted with it"),

  // ---- Public: checkout & orders -------------------------------------
  r("POST", "/api/v1/public/cart-share", "public", "Mint a signed cart-share link (ADV-19, doc 22). Body: { lines: [{ variantId, quantity }] }"),
  r("GET", "/api/v1/public/checkout-config", "public", "The storefront checkout's field configuration (doc 28): labels, placeholders, visibility, required flags and the merchant's extra fields, in render order"),
  r("POST", "/api/v1/public/checkout/capture", "public", "Abandoned-checkout capture (wave 22, doc 17 batch O4)"),
  r("GET", "/api/v1/public/delivery-slots", "public", "The delivery time bands the checkout (and the admin manual builder) can offer, from Settings orders.delivery_slots via src/checkout/delivery-slots (BD defaults"),
  r("GET", "/api/v1/public/download/{token}", "public", "Redeem a digital download grant (wave 15, doc 16 P7). The token is a bearer secret issued at fulfilment (order PAID); only its SHA-256 hash is stored, so this"),
  r("GET", "/api/v1/public/gift-cards/status", "public", "Gift-card module status for checkout: whether the module is on, so the checkout page can render the code field (ADV-18)"),
  r("POST", "/api/v1/public/newsletter", "public", "Newsletter subscribe"),
  r("DELETE", "/api/v1/public/newsletter", "public", "Unsubscribe an email address from the newsletter"),
  r("POST", "/api/v1/public/orders/{id}/amend", "public", "Accept a funnel one-click offer (doc 34): funnel-token + phone bound; appends the offer line via the order-edit service, or a held companion order when it refuses"),
  r("POST", "/api/v1/public/orders/{id}/otp", "public", "Verify an order OTP (doc 17, O3): the phone in the body must match the order's phone before the code is ever checked; unknown id and phone mismatch return the same generic 404"),
  r("POST", "/api/v1/public/orders/{id}/otp/resend", "public", "(Re)issue an order OTP and queue its SMS (doc 17, O3); same phone binding as the verify endpoint (unknown id and phone mismatch return the same generic 404); 60-second cooldown between issues"),
  r("GET", "/api/v1/public/payment-methods", "public", "The payment methods a customer may actually pick at checkout, computed from Admin > Settings > Payments (payment.<method>.enabled / .mode) filtered"),
  r("GET", "/api/v1/public/pickup-points", "public", "The click & collect pickup points the checkout can offer, from Settings stores.pickup_points via src/checkout/pickup-points (EMPTY list when the merchant has"),
  r("GET", "/api/v1/public/push/config", "public", "The VAPID public key the browser needs to create a push subscription, and whether push sending is configured at all. The public key is not a secret (it ships to every"),
  r("POST", "/api/v1/public/push/subscriptions", "public", "Push subscriptions — customer-facing subscribe / unsubscribe"),
  r("DELETE", "/api/v1/public/push/subscriptions", "public", "Push subscriptions — customer-facing subscribe / unsubscribe"),

  // ---- Public: vertical services -------------------------------------
  r("POST", "/api/v1/public/pharmacy/rx-check", "public", "Prescription gate check: does any of the posted variant ids require a prescription upload? (ADV-22)"),
  r("GET", "/api/v1/public/pod/config", "public", "The print-on-demand choices the checkout can offer (ADV-23 vertical 5, wave 56)"),
  r("GET", "/api/v1/public/rental/availability", "public", "Rental availability for a variant over a date window (stock-overlap check; an unrentable window returns availableUnits 0 with a reason) (ADV-23)"),
  r("GET", "/api/v1/public/rental/config", "public", "The rental choices the checkout can offer (ADV-23 vertical 3, wave 56)"),
  r("GET", "/api/v1/public/restaurant/config", "public", "The restaurant fulfilment choices the checkout can offer (ADV-23, wave 56)"),
  r("GET", "/api/v1/public/services/availability", "public", "Service booking availability for a variant on a date (slot calendar) (ADV-23)"),
  r("GET", "/api/v1/public/services/config", "public", "The booking choices the checkout can offer (ADV-23, wave 56)"),

  // ---- Public: portals -----------------------------------------------
  r("POST", "/api/v1/public/reseller/login", "public", "Reseller portal login (ADV-12) — phone + attribution code"),
  r("POST", "/api/v1/public/reseller/logout", "public", "Reseller portal logout (ADV-12) — clears the session cookie. The v1 token is stateless (no server-side session row), so logout is a cookie clear; the token itself expires within its 7-day TTL"),
  r("GET", "/api/v1/public/reseller/me", "public", "Reseller portal \"me\" (ADV-12) — the signed-in reseller's dashboard: code + referral link, tier + progress, attributed orders (customer phone MASKED), commission ledger, payout balances + requests"),
  r("GET", "/api/v1/public/reseller/payouts", "public", "Reseller portal payout requests (ADV-12)"),
  r("POST", "/api/v1/public/reseller/payouts", "public", "Request a reseller payout (ADV-12)"),
  r("POST", "/api/v1/public/vendor/kyc/submit", "public", "Vendor KYC submission (ADV-13) — the vendor marks their KYC as submitted (NOT_SUBMITTED / DOCUMENTS_REQUESTED / REJECTED -> PENDING)"),
  r("POST", "/api/v1/public/vendor/login/request-otp", "public", "Vendor portal login, step 1 (ADV-13) — request a one-time code"),
  r("POST", "/api/v1/public/vendor/login/verify", "public", "Vendor portal login, step 2 (ADV-13) — verify the one-time code and issue the session. The code is single-use (consumed by a successful verify)"),
  r("POST", "/api/v1/public/vendor/logout", "public", "Vendor portal logout (ADV-13) — clears the session cookie. The v1 token is stateless (no server-side session row), so logout is a cookie clear; the token itself expires within its 7-day TTL"),
  r("GET", "/api/v1/public/vendor/me", "public", "Vendor portal \"me\" (ADV-13) — the signed-in vendor's dashboard: shop info + KYC state, own products (stock as recorded), orders containing their products (customer phone MASKED), the commission ledger and the payout summary"),
  r("GET", "/api/v1/public/vendor/payouts", "public", "Vendor portal payout requests (schema wave 2) — mirrors the reseller portal route (ADV-12) exactly in shape and honesty"),
  r("POST", "/api/v1/public/vendor/payouts", "public", "Request a vendor payout (schema wave 2)"),
  r("POST", "/api/v1/public/vendor/products", "public", "Vendor product submission (ADV-13) — a signed-in vendor submits a listing into the staff approval queue (VendorProduct with approval PENDING_REVIEW — the same queue the admin vendors page and PATCH /api/v1/admin/vendors/[id] decide on)"),

  // ---- Partner -------------------------------------------------------
  r("GET", "/api/v1/partner/customers", "partner", "List customers for a partner (Bearer API key, customers:read scope; phones masked, social-binding fields never selected)"),
  r("GET", "/api/v1/partner/orders", "partner", "List orders for a partner (Bearer API key, orders:read scope; phones are masked, names/addresses/emails are not part of this surface)"),
  r("GET", "/api/v1/partner/products", "partner", "List products for a partner (Bearer API key, products:read scope; same shape as the admin product list minus cost/PII — variant costPoisha is never selected)"),

  // ---- Machine / provider endpoints (excluded from the published spec) ---
  x("GET", "/api/v1/admin/system/health", "admin", "Internal health probe (live DB/Redis/search checks; booleans + not_configured markers + status word only)", "Internal operations probe; not part of the client API contract."),
  x("GET", "/api/internal/keep-warm", "public", "Database keep-warm probe (SELECT 1 via the app Prisma client; returns only ok + latency ms)", "Internal operations probe (scheduled ping so the database does not suspend); not part of the client API contract."),
  x("GET", "/api/v1/public/account/auth/facebook/callback", "public", "Facebook OAuth callback — Facebook redirects the customer's browser here after consent; the code is exchanged server-side and the customer session is created", "OAuth provider redirect target, not a client-called contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/account/auth/google/callback", "public", "Google OAuth callback — Google redirects the customer's browser here after consent; the code is exchanged server-side and the customer session is created", "OAuth provider redirect target, not a client-called contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/inbox/webhook", "public", "RETIRED legacy webhook — always 410 Gone, no handshake accepted; canonical receiver is /api/v1/public/meta/webhook", "Retired machine endpoint (W1): answers 410 {error:{code:RETIRED}} and ingests nothing. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/inbox/webhook", "public", "RETIRED legacy webhook — always 410 Gone, nothing ingested; canonical receiver is /api/v1/public/meta/webhook", "Retired machine endpoint (W1): answers 410 {error:{code:RETIRED}} and ingests nothing. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/meta/webhook", "public", "Meta webhook verification handshake (hub.challenge; works while module.f_commerce is OFF so setup verification can precede activation)", "Third-party callback: verify-token machine endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/meta/webhook", "public", "Meta webhook event delivery for Messenger / Instagram / WhatsApp (X-Hub-Signature-256 verified before parse; module.f_commerce OFF -> 200 {received:true, ignored:feature_off}, nothing stored)", "Third-party callback: signature-verified machine endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/payments/bkash/callback", "public", "bKash Tokenized Checkout return URL — the gateway redirects the payer here; the payment is executed and verified server-side, the browser result is never trusted", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/payments/nagad/callback", "public", "Nagad checkout callback — Nagad redirects the payer here; the payment is verified server-side against Nagad before any order update", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/payments/nagad/callback", "public", "Nagad checkout callback (POST form) — the payment is verified server-side against Nagad before any order update", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/payments/sslcommerz/callback", "public", "SSLCommerz payment return URL (success/fail/cancel redirect target); the payment is validated server-side via the validation API", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/payments/sslcommerz/callback", "public", "SSLCommerz payment return (POST) — validated server-side via the validation API before any order update", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/payments/sslcommerz/ipn", "public", "SSLCommerz IPN listener (server-to-server payment notification; verified via the validation API before any order update)", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("GET", "/api/v1/public/payments/upay/callback", "public", "Upay payment callback — the payer is redirected here; the payment is confirmed server-side by invoice query before any order update", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/payments/upay/callback", "public", "Upay payment callback (POST form) — confirmed server-side by invoice query before any order update", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/payments/upay/ipn", "public", "Upay IPN listener (server-to-server payment notification; confirmed server-side before any order update)", "Payment-gateway machine/redirect endpoint, not a client contract. Kept in the registry for the filesystem check only."),
  x("POST", "/api/v1/public/sms/dlr", "public", "SMS delivery-report (DLR) callback from the configured SMS gateway; applied to the notification log by provider message id", "Provider callback: machine endpoint, not a client contract. Kept in the registry for the filesystem check only."),
];

/** Derive the route file for a registry path (used by the FS checker). */
export function routeFileForPath(path: string): string {
  const segments = path
    .replace(/^\//, "")
    .split("/")
    .map((seg) => (seg.startsWith("{") && seg.endsWith("}") ? `[${seg.slice(1, -1)}]` : seg));
  return `app/${segments.join("/")}/route.ts`;
}

function tagForPath(path: string): string {
  if (path === "/api/openapi.json") return "Meta";
  const parts = path.split("/").filter(Boolean); // [api, v1, admin|public|partner, group, ...]
  const scope = parts[2] ?? "public";
  const group = parts[3] ?? scope;
  const pretty = group.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  if (scope === "admin") return `Admin · ${pretty}`;
  if (scope === "partner") return `Partner · ${pretty}`;
  return `Public · ${pretty}`;
}

interface OpenApiOperation {
  summary: string;
  tags: string[];
  security?: Array<Record<string, string[]>>;
  responses: Record<string, { description: string; content?: Record<string, { schema: { $ref: string } }> }>;
}

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description: string };
  tags: Array<{ name: string }>;
  paths: Record<string, Partial<Record<string, OpenApiOperation>>>;
  components: {
    securitySchemes: Record<string, { type: string; scheme?: string; description: string }>;
    schemas: Record<string, unknown>;
  };
}

export function buildOpenApiDocument(
  storeName = "",
  options: { includeAdmin?: boolean } = {},
): OpenApiDocument {
  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  const tags = new Set<string>();

  for (const entry of API_ROUTE_REGISTRY) {
    if (!entry.includeInSpec) continue;
    // W4 (2026-12-19): the public document must not map the admin
    // surface. Default = public + partner operations only; admin
    // operations (and the admin auth endpoints, whose registry
    // auth is "public" because they are pre-login) appear only
    // when a caller explicitly asks for the full internal spec.
    // The registry itself is untouched — filesystem/consistency
    // checks keep seeing every route.
    if (
      !options.includeAdmin &&
      (entry.auth === "admin" || entry.path.startsWith("/api/v1/admin/"))
    ) {
      continue;
    }
    const tag = tagForPath(entry.path);
    tags.add(tag);
    const operation: OpenApiOperation = {
      summary: entry.summary,
      tags: [tag],
      responses: {
        "200": {
          description: "Success envelope",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ApiSuccess" } } },
        },
        default: {
          description: "Error envelope",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
        },
      },
    };
    if (entry.auth === "admin") operation.security = [{ adminSessionCookie: [] }];
    if (entry.auth === "partner") operation.security = [{ partnerApiKey: [] }];
    (paths[entry.path] ??= {})[entry.method.toLowerCase()] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: `${displayStoreName(storeName, "en")} API`,
      version: "1.0.0",
      description:
        "Versioned API for this store. Success responses use { data, meta }; errors use { error: { code, message, details } }. Money is integer poisha in request/response bodies unless a summary says otherwise.",
    },
    tags: [...tags].sort().map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        // Only advertised when admin operations are in the document.
        ...(options.includeAdmin
          ? {
              adminSessionCookie: {
                type: "apiKey",
                description:
                  "HttpOnly admin session cookie issued by POST /api/v1/admin/auth/login (plus the 2FA step when enabled). Every admin operation also enforces a per-route permission server-side.",
              },
            }
          : {}),
        partnerApiKey: {
          type: "http",
          scheme: "bearer",
          description: "Scoped Bearer API key issued in Admin > Webhooks > API keys (stored hash-only; the plain key is shown once at creation). Each partner operation requires its named scope (e.g. orders:read).",
        },
      },
      schemas: {
        ApiSuccess: {
          type: "object",
          required: ["data"],
          properties: {
            data: { description: "Operation payload (shape varies by operation)" },
            meta: { type: "object", description: "Pagination / provenance metadata" },
          },
        },
        ApiError: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: { description: "Optional structured details (e.g. Zod issues)" },
              },
            },
          },
        },
      },
    },
  };
}
