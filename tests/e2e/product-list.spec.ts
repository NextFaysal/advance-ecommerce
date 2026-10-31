/**
 * E2E — storefront product list. First run: 2026-10-31 (Wave 4D) via
 * tests/e2e/run-e2e.sh. Works best with the seed/sample catalog; with
 * an empty DB the empty-state test is the meaningful one. Selectors
 * use roles/text for now — tighten them to data-testid attributes
 * when those land on the product components.
 */
import { expect, test } from "@playwright/test";

test.describe("storefront product list", () => {
  test("shop page loads and shows products or an honest empty state", async ({ page }) => {
    await page.goto("/shop");
    await expect(page).toHaveTitle(/.+/);

    const productLinks = page.locator('a[href^="/product/"]');
    const emptyState = page.getByText(/no products|kono product|পণ্য নেই/i);
    await expect(productLinks.first().or(emptyState)).toBeVisible({ timeout: 10_000 });
  });

  test("search with a Banglish term returns a result or a no-result state", async ({ page }) => {
    await page.goto("/search?q=sharee");
    const productLinks = page.locator('a[href^="/product/"]');
    const noResult = page.getByText(/no result|kichu pawa jay ni|পাওয়া যায়নি/i);
    await expect(productLinks.first().or(noResult)).toBeVisible({ timeout: 10_000 });
  });

  test("product detail opens from the list when a product exists", async ({ page }) => {
    await page.goto("/shop");
    const firstProduct = page.locator('a[href^="/product/"]').first();
    const emptyState = page.getByText(/no products|kono product|পণ্য নেই/i);
    // The shop grid renders client-side: wait for products OR the
    // empty state before counting, otherwise the count races the
    // fetch and the test skips spuriously (first-run finding on
    // mobile-360, where the same catalog passed on desktop).
    await expect(firstProduct.or(emptyState)).toBeVisible({ timeout: 10_000 });
    if ((await firstProduct.count()) === 0) {
      test.skip(true, "No products in this environment (empty catalog)");
    }
    await firstProduct.click();
    await expect(page).toHaveURL(/\/product\//);
    // Price must render in BDT from integer poisha — never a float artifact.
    await expect(page.getByText(/৳/).first()).toBeVisible();
    await expect(page.getByText(/\.\d{3,}/).first()).toHaveCount(0);
  });
});
