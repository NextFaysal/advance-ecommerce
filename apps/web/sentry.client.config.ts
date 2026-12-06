/**
 * Sentry — browser init (Wave D, 2026-12-06).
 *
 * ENV-GATED NO-OP: the browser SDK initialises ONLY when
 * NEXT_PUBLIC_SENTRY_DSN is set. Unset, this module — injected into
 * the client bundle by withSentryConfig (see next.config.mjs) — does
 * nothing: no client, no capture, no traffic. The client DSN is a
 * separate variable from the server's SENTRY_DSN on purpose: only a
 * value the operator explicitly marks public reaches the browser.
 */
import * as Sentry from "@sentry/nextjs";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
  });
}
