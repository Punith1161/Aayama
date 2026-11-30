import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE_URL, USER_A, dismissTour, onboard, skipReason, unique } from "./helpers";

/** axe on key pages (§21). Fails on serious/critical WCAG 2.1 A/AA violations. */
async function audit(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`)).toEqual([]);
}

test.describe("accessibility", () => {
  test.skip(!BASE_URL, skipReason.base);

  test("login page", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE_URL });
    const page = await ctx.newPage();
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in to Aayama" })).toBeVisible();
    await audit(page);
    await ctx.close();
  });

  test.describe("signed in", () => {
    test.skip(!USER_A, skipReason.userA);
    test.use({ storageState: USER_A });

    test("onboarding wizard (every step is keyboard reachable)", async ({ page }) => {
      await page.goto("/onboarding?new=1");
      await expect(page.getByRole("heading", { level: 1, name: "How will you use Aayama?" })).toBeVisible();
      await audit(page);
      // Keyboard only: arrow keys move between template radios, Enter on Continue advances.
      await page.getByRole("radio").first().focus();
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("radio").nth(1)).toBeChecked();
      await page.getByTestId("wizard-continue").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { level: 1, name: "Name your workspace" })).toBeFocused();
      await expect(page.getByRole("status").filter({ hasText: /Step 2 of \d/ })).toHaveCount(1);
      await audit(page);
    });

    test("dashboard", async ({ page }) => {
      const slug = process.env.E2E_WORKSPACE_SLUG ?? (await onboard(page, { template: "Personal", name: unique("A11y Home") })).slug;
      await page.goto(`/w/${slug}`);
      await dismissTour(page);
      await expect(page.getByRole("button", { name: /Edit layout|Add widgets/ })).toBeVisible();
      await audit(page);
    });
  });
});
