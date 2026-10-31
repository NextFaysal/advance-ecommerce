/**
 * E2E — admin login flow. First run: 2026-10-31 (Wave 4D) via
 * tests/e2e/run-e2e.sh against a local production server.
 * Requires: seeded staff user, and env:
 *   E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD
 * The whole suite skips when those env vars are missing — it never
 * hardcodes a credential. If the seeded user has 2FA enabled, the
 * happy-path test needs a TOTP step added once enrolment lands.
 * NOTE: this spec is the only one that logs in as E2E_ADMIN_EMAIL —
 * the login rate limiter (5 attempts / 15 min per IP+identifier,
 * counting successes) forces per-spec accounts; see seed-e2e.ts.
 */
import { expect, test } from "@playwright/test";

const adminEmail = process.env["E2E_ADMIN_EMAIL"];
const adminPassword = process.env["E2E_ADMIN_PASSWORD"];
const hasCreds = typeof adminEmail === "string" && typeof adminPassword === "string";

test.describe("admin login", () => {
  test.skip(!hasCreds, "E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD not set");

  test("staff can log in and reach /admin", async ({ page }) => {
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: /admin login/i })).toBeVisible();

    await page.getByLabel(/email \/ phone/i).fill(adminEmail as string);
    await page.getByLabel(/^password$/i).fill(adminPassword as string);
    await page.getByRole("button", { name: /^login$/i }).click();

    // Login page redirects to /admin on success (or shows the TOTP step).
    await expect(page).toHaveURL(/\/admin(\/)?($|\?)/, { timeout: 10_000 });
  });

  test("wrong password shows a generic error, never 'user not found'", async ({ page }) => {
    await page.goto("/admin/login");
    await page.getByLabel(/email \/ phone/i).fill(adminEmail as string);
    await page.getByLabel(/^password$/i).fill("wrong-password-123");
    await page.getByRole("button", { name: /^login$/i }).click();

    // The app renders the message in a <p role="alert">; a bare
    // getByRole("alert") also matches Next's route announcer div
    // (strict-mode violation, first-run finding).
    const alert = page.locator("p[role='alert']");
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText(/not found|no such user/i);
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test("unauthenticated /admin redirects to login (middleware)", async ({ page }) => {
    await page.context().clearCookies();
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login/);
  });
});
