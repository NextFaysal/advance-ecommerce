/**
 * E2E — guest checkout with COD. First run: 2026-10-31 (Wave 4D) via
 * tests/e2e/run-e2e.sh against a local production server. The order
 * API is DB-backed now (the "(MOCK)" era ended with Prisma wiring):
 * a placed order IS persisted.
 *   - env: E2E_SEED_PRODUCT_SLUG (a purchasable, in-stock product —
 *     fixture provided by tests/e2e/seed-e2e.ts)
 * No payment gateway is touched: payment method is COD only.
 */
import { expect, test } from "@playwright/test";

const slug = process.env["E2E_SEED_PRODUCT_SLUG"];

test.describe("checkout — COD", () => {
  test.skip(typeof slug !== "string", "E2E_SEED_PRODUCT_SLUG not set");

  test("guest can place a COD order with a BD phone", async ({ page }) => {
    await page.goto(`/product/${slug as string}`);

    // Product page -> checkout. The PDP's buy button is labelled
    // "Buy Now" / "অর্ডার করুন" (first-run finding: the scaffolding's
    // "Order Now" wording never existed on the composed PDP).
    const orderNow = page
      .getByRole("button", { name: /buy now|order now|অর্ডার করুন|checkout/i })
      .first();
    await orderNow.click();
    await expect(page).toHaveURL(/\/checkout/, { timeout: 10_000 });

    await page.getByLabel(/name|নাম/i).first().fill("E2E Customer");
    // The phone field's label is "Mobile number" (first-run findings:
    // the scaffolding's phone|ফোন|মোবাইল pattern never matched it,
    // and a bare /mobile/ matches the "Mobile quick navigation" nav's
    // aria-label first — hence the anchored "mobile number").
    // BD mobile format 01[3-9]XXXXXXXX (test number, not a real subscriber).
    await page.getByLabel(/mobile number|phone|ফোন|মোবাইল/i).first().fill("01700000000");
    await page.getByLabel(/detailed address|ঠিকানা/i).first().fill("House 1, Road 1, Dhanmondi, Dhaka");

    // Address hierarchy selects exist in the checkout form (Division >
    // District > Upazila). Fill the first enabled option of each when
    // present; geo seed is sample-only today, so this stays defensive.
    const selects = page.locator("select");
    const selectCount = await selects.count();
    for (let i = 0; i < selectCount; i += 1) {
      const select = selects.nth(i);
      if (await select.isEnabled()) {
        const options = await select.locator("option").all();
        if (options.length > 1) {
          const value = await options[1]?.getAttribute("value");
          if (value) await select.selectOption(value);
        }
      }
    }

    // COD is the default/manual payment path in the mock flow.
    const cod = page.getByLabel(/cash on delivery|ক্যাশ অন ডেলিভারি|cod/i).first();
    if ((await cod.count()) > 0) await cod.check().catch(async () => cod.click());

    await page.getByRole("button", { name: /place order|অর্ডার কনফার্ম|confirm/i }).first().click();

    // Confirmation shows an order number (ORD-...) or a success message.
    await expect(
      page.getByText(/ORD-\d+|order placed|অর্ডার.*সফল|ধন্যবাদ/i).first(),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("checkout rejects an invalid BD phone", async ({ page }) => {
    test.skip(typeof slug !== "string", "E2E_SEED_PRODUCT_SLUG not set");
    // The checkout form only renders with items in the cart (an empty
    // /checkout visit shows no form — the scaffolding version of this
    // test therefore always skipped). Enter via Buy Now like the
    // happy path, fill everything EXCEPT a valid phone, and submit:
    // the order must not be placed.
    await page.goto(`/product/${slug as string}`);
    await page
      .getByRole("button", { name: /buy now|order now|অর্ডার করুন|checkout/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/checkout/, { timeout: 10_000 });
    await page.getByLabel(/name|নাম/i).first().fill("E2E Customer");
    await page
      .getByLabel(/detailed address|ঠিকানা/i)
      .first()
      .fill("House 1, Road 1, Dhanmondi, Dhaka");
    const phone = page.getByLabel(/mobile number|phone|ফোন|মোবাইল/i).first();
    await phone.fill("01200000000"); // 012 is not a valid BD mobile prefix.
    await page.getByRole("button", { name: /place order|confirm/i }).first().click();
    await expect(page.getByText(/phone|ফোন/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/checkout/);
  });
});
