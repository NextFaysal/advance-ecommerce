/**
 * RETIRED — wave 1D, 2026-10-31 (doc 36 audit item A14).
 *
 * This file was an orphaned v2-release leftover "live courier
 * adapter" that FABRICATED success rates (93–95%) and fake
 * fallback bookings — its own header already declared
 * "DO NOT WIRE". It had NO importers anywhere in the tree
 * (verified by grep over src + app before stubbing, including
 * every exported symbol: SteadfastLiveProvider,
 * PathaoLiveProvider, getLiveCourierProvider) and was a trap:
 * any future import would have wired invented courier data
 * into production code.
 *
 * The real courier adapters are src/integrations/steadfast.ts,
 * pathao.ts, redx.ts, ecourier.ts and paperfly.ts (with their
 * *-resolver.ts companions).
 *
 * This stub replaces the dangerous content; nothing imports
 * from here. It stays as an inert file (instead of a deletion)
 * because the GitHub snapshot-push flow cannot delete remote
 * files — the same orphan pattern as
 * app/admin/payments/demo-data.ts.
 */
export {};
