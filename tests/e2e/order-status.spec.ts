/**
 * E2E — admin order status transition. First run: 2026-10-31
 * (Wave 4D) via tests/e2e/run-e2e.sh.
 * Requires: seeded staff user and a seeded PENDING order PER PROJECT
 * (the transition mutates the order, so mobile/desktop cannot share
 * one). Env:
 *   E2E_ORDERS_EMAIL (falls back to E2E_ADMIN_EMAIL),
 *   E2E_ADMIN_PASSWORD,
 *   E2E_SEED_ORDER_ID_MOBILE / E2E_SEED_ORDER_ID_DESKTOP
 *   (minted fresh per run by tests/e2e/seed-e2e.ts)
 * This spec logs in as E2E_ORDERS_EMAIL because the login rate
 * limiter budgets 5 attempts / 15 min per IP+identifier (successes
 * included) — see seed-e2e.ts header.
 * The transition under test is PENDING -> CONFIRMED, which the order
 * state machine allows; an invalid transition must be rejected by the
 * UI/API and is covered at unit level, not here.
 */
import { expect, test, type Page } from "@playwright/test";

const adminEmail = process.env["E2E_ORDERS_EMAIL"] ?? process.env["E2E_ADMIN_EMAIL"];
const adminPassword = process.env["E2E_ADMIN_PASSWORD"];
const ready = typeof adminEmail === "string" && typeof adminPassword === "string";

function orderIdForProject(projectName: string): string | undefined {
  return projectName.startsWith("mobile")
    ? process.env["E2E_SEED_ORDER_ID_MOBILE"]
    : process.env["E2E_SEED_ORDER_ID_DESKTOP"];
}

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto("/admin/login");
  await page.getByLabel(/email \/ phone/i).fill(adminEmail as string);
  await page.getByLabel(/^password$/i).fill(adminPassword as string);
  await page.getByRole("button", { name: /^login$/i }).click();
  await expect(page).toHaveURL(/\/admin(\/)?($|\?)/, { timeout: 10_000 });
}

test.describe("admin order status transition", () => {
  test.skip(!ready, "E2E_ORDERS_EMAIL / E2E_ADMIN_PASSWORD not set");

  test("PENDING order can be confirmed from the order detail page", async ({
    page,
  }, testInfo) => {
    const orderId = orderIdForProject(testInfo.project.name);
    test.skip(typeof orderId !== "string", "No fixture order id for this project");
    await loginAsAdmin(page);
    await page.goto(`/admin/orders/${orderId as string}`);

    await expect(page.getByText(/PENDING/i).first()).toBeVisible({ timeout: 10_000 });

    // Next-step button in the detail shell (One-Click / status actions).
    await page
      .getByRole("button", { name: /confirm|কনফার্ম/i })
      .first()
      .click();

    await expect(page.getByText(/CONFIRMED/i).first()).toBeVisible({ timeout: 10_000 });
    // The detail page confirms the transition with a saved-status
    // message naming both states ("PENDING → CONFIRMED") — which is
    // why the scaffolding's "no PENDING text anywhere" assertion
    // could never pass: the confirmation itself contains the word.
    // Asserting the from→to message is the stronger check anyway.
    await expect(page.getByText(/PENDING\s*→\s*CONFIRMED/i).first()).toBeVisible({
      timeout: 10_000,
    });
  });

  test("order list filters by status", async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto("/admin/orders");
    await expect(page.getByRole("heading", { name: /orders/i }).first()).toBeVisible({
      timeout: 10_000,
    });
    const pendingTab = page.getByRole("button", { name: /pending/i }).first();
    if ((await pendingTab.count()) > 0) {
      await pendingTab.click();
      await expect(page).toHaveURL(/status=PENDING|pending/i);
    }
  });
});
