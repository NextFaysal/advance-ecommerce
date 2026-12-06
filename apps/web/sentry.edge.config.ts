/**
 * Sentry — edge runtime init (Wave D, 2026-12-06).
 *
 * ENV-GATED NO-OP, same contract as sentry.server.config.ts: nothing
 * is initialised unless SENTRY_DSN is set in the server env. Loaded
 * by instrumentation.ts register() on the edge runtime.
 */
import * as Sentry from "@sentry/nextjs";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
  });
}
