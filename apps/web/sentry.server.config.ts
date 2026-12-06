/**
 * Sentry — server runtime init (Wave D, 2026-12-06).
 *
 * ENV-GATED NO-OP: Sentry is initialised ONLY when SENTRY_DSN is set
 * in the server env. With the variable unset/empty this module does
 * nothing at all — no client is created, no events are captured, no
 * network traffic happens — so an install without a Sentry account
 * behaves byte-for-byte as before this wiring existed. Loaded by
 * instrumentation.ts register() on the nodejs runtime.
 */
import * as Sentry from "@sentry/nextjs";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    // Error capture is the point of this wiring; tracing stays at a
    // low sample rate so an enabled install does not flood its quota
    // with storefront page views.
    tracesSampleRate: 0.1,
  });
}
