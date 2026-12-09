/**
 * Server startup wiring (Next instrumentation).
 *
 * Installs the DB-backed sources behind the app's synchronous reader
 * contracts, once per server process:
 * - Feature flags: the Prisma-backed source (src/lib/feature-flags-db)
 *   is installed behind the unified reader in src/lib/feature-flags.ts
 *   and hydrated from the FeatureFlag table, so module gates read the
 *   persisted state (seeded all OFF) instead of per-process defaults.
 * - Coupon snapshot: the marketing repository's snapshot is refreshed
 *   from the Coupon/CouponUsage tables so checkout evaluation sees DB
 *   coupons (with restart-proof usage counts) from the first request.
 * - Call-center auto tasks: the order-event handler in
 *   src/callcenter/auto-tasks.ts is subscribed to the domain-event bus
 *   (fraud-review order -> confirmation task; FAILED/RETURNED delivery
 *   -> rescue task; idempotent per order+kind, flag-gated per event).
 * - Redis URL: src/lib/redis-config.ts resolves the dashboard Setting
 *   `general.redis.url` (override) over env REDIS_URL (fallback) and
 *   writes the result into process.env.REDIS_URL, so every Redis
 *   consumer that reads the env (cache, pub/sub, BullMQ queue
 *   factories, OTP stores) connects to the dashboard-configured
 *   instance without knowing the Setting exists.
 *
 * Both are best-effort at boot: on a DB failure the app still starts
 * fail-closed (flags OFF = catalogue defaults; coupon snapshot warms
 * again on first module load / admin write), and the API routes that
 * need the DB answer 503 honestly.
 */
import * as Sentry from "@sentry/nextjs";

/**
 * Sentry request-error hook (Wave D): Next calls this for every
 * server-side request error. captureRequestError is itself a no-op
 * until a DSN initialised the SDK (see the sentry.*.config.ts files
 * loaded in register() below — all env-gated on SENTRY_DSN /
 * NEXT_PUBLIC_SENTRY_DSN), so wiring the hook unconditionally costs
 * an install without Sentry exactly nothing.
 */
export const onRequestError = Sentry.captureRequestError;

export async function register(): Promise<void> {
  // Sentry runtime configs (env-gated no-ops when no DSN is set).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // The two boot loads are independent — run them in parallel so a
  // cold instance pays max(flags, coupons) instead of their sum
  // before its first request. Each keeps its own try/catch: one
  // failing neither blocks the other nor crashes boot.
  await Promise.all([
    (async () => {
      try {
        const { ensureDbFeatureFlags } = await import("./src/lib/feature-flags-db");
        await ensureDbFeatureFlags();
      } catch {
        // Fail-closed: flags remain on the in-memory catalogue defaults.
      }
    })(),
    (async () => {
      try {
        const { refreshCouponSnapshot } = await import("./src/marketing/repository");
        await refreshCouponSnapshot();
      } catch {
        // Snapshot also warms at module load; checkout falls back safely.
      }
    })(),
    (async () => {
      try {
        // Redis URL resolution (redis-config): best-effort like the
        // two loads above — on a DB failure the env value (or the
        // no-Redis in-memory fallback) simply stays in effect.
        const { applyResolvedRedisUrl } = await import("./src/lib/redis-config");
        await applyResolvedRedisUrl();
      } catch {
        // Consumers keep reading the operator's env REDIS_URL.
      }
    })(),
  ]);
  try {
    // Call-center auto tasks: subscribe to the order event bus so
    // fraud-review orders and failed/returned deliveries create call
    // tasks without any manual step (src/callcenter/auto-tasks.ts).
    // The handler itself checks the module.call_center flag per event
    // and never throws; registration is globalThis-guarded.
    const { ensureCallTaskAutoGeneration } = await import("./src/callcenter/auto-tasks");
    ensureCallTaskAutoGeneration();
  } catch {
    // Auto-generation is additive — the manual call-center flow is
    // unaffected if this wiring ever fails to load.
  }
}
