/**
 * RETIRED — wave 1D, 2026-10-31 (doc 36 audit item A14).
 *
 * This file was an orphaned v2-release leftover "live payment
 * adapter" whose verify() FABRICATED results — it returned
 * PAID / 10000 poisha without any gateway call. It had NO
 * importers anywhere in the tree (verified by grep over src +
 * app before stubbing, including every exported symbol:
 * BkashLiveGateway, SslCommerzLiveGateway, getLivePaymentGateway)
 * and was a trap: any future import would have wired fake
 * payment verification into production code.
 *
 * The real payment adapters are src/integrations/bkash/,
 * src/integrations/nagad.ts and src/integrations/sslcommerz.ts
 * (with their Settings-backed credential resolvers).
 *
 * This stub replaces the dangerous content; nothing imports
 * from here. It stays as an inert file (instead of a deletion)
 * because the GitHub snapshot-push flow cannot delete remote
 * files — the same orphan pattern as
 * app/admin/payments/demo-data.ts.
 */
export {};
