/**
 * Playwright config — Agent 12 (E2E scaffolding, Step 36 base).
 * First real run: 2026-10-31 (Wave 4D) against a local PRODUCTION
 * server. Single documented command:  bash tests/e2e/run-e2e.sh
 * (loads env, seeds fixtures + a fresh PENDING order, starts the
 * server, runs the suite, kills the server).
 *
 * Manual prerequisites:
 *   1. Runner + browser (already devDependencies of the root package):
 *        npx playwright install chromium
 *   2. Local stack up (Postgres/Redis/Meilisearch), base seed run
 *      (`pnpm db:seed`), first Owner created with the E2E credentials.
 *   3. Test env in apps/web/.env.local (local only, never committed):
 *        E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_SEED_PRODUCT_SLUG,
 *        E2E_ORDERS_EMAIL, E2E_SETTINGS_EMAIL (per-spec login accounts
 *        — the login rate limiter budgets per identifier, see
 *        tests/e2e/seed-e2e.ts). Fixture order ids
 *        (E2E_SEED_ORDER_ID_MOBILE / _DESKTOP) are minted fresh per
 *        run by seed-e2e.ts (the order-status spec mutates its order).
 *
 * Projects: a 360px low-end Android-sized mobile viewport (the primary
 * BD admin device class) and a desktop viewport.
 */
import { defineConfig } from "@playwright/test";

const baseURL = process.env["E2E_BASE_URL"] ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 1 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "mobile-360",
      use: {
        viewport: { width: 360, height: 740 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent:
          "Mozilla/5.0 (Linux; Android 13; Redmi Note 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
      },
    },
    {
      name: "desktop",
      use: {
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
      },
    },
  ],
  webServer: {
    // Production server (pnpm is not on PATH on this VM — use the
    // pinned npx invocation). Reuses a server already on the port;
    // run-e2e.sh normally starts/stops it explicitly.
    command: "npx --yes pnpm@10.0.0 --filter web start",
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
