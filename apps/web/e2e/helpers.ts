import { expect, type Page } from "@playwright/test";

export const BASE_URL = process.env.E2E_BASE_URL;
export const USER_A = process.env.E2E_USER_A_STORAGE;
export const USER_B = process.env.E2E_USER_B_STORAGE;

export const skipReason = {
  base: "E2E_BASE_URL is not set — E2E specs run only against a live deployment",
  userA: "E2E_BASE_URL and E2E_USER_A_STORAGE are required",
  users: "E2E_BASE_URL, E2E_USER_A_STORAGE and E2E_USER_B_STORAGE are required",
};

export const unique = (prefix: string) => `${prefix} ${Date.now().toString(36)}`;

/** Walk the onboarding wizard (fresh run via ?new=1) and return the workspace slug. */
export async function onboard(page: Page, opts: { template: "Personal" | "Office / Team" | "Freelance" | "Something else"; name: string; createOrg?: string }): Promise<{ slug: string; joinCode?: string; orgSlug?: string }> {
  await page.goto("/onboarding?new=1");
  await expect(page.getByRole("heading", { level: 1, name: "How will you use Aayama?" })).toBeVisible();
  await page.getByRole("radio", { name: new RegExp(`^${opts.template.replace("/", "\\/")}`) }).check();
  await page.getByTestId("wizard-continue").click();

  await expect(page.getByRole("heading", { level: 1, name: "Name your workspace" })).toBeFocused();
  await page.getByLabel("Workspace name").fill(opts.name);
  await page.getByTestId("wizard-continue").click();

  await expect(page.getByRole("heading", { level: 1, name: "Choose modules" })).toBeVisible();
  const checked = await page.locator("input[data-module]:checked").count();
  if (checked === 0) await page.locator("input[data-module]").first().check({ force: true });
  await page.getByTestId("wizard-continue").click();

  let joinCode: string | undefined;
  let orgSlug: string | undefined;
  if (opts.template === "Office / Team") {
    await expect(page.getByRole("heading", { level: 1, name: "Organisation" })).toBeVisible();
    if (opts.createOrg) {
      await page.getByLabel("Organisation name").fill(opts.createOrg);
      await page.getByRole("button", { name: "Create organisation" }).click();
      joinCode = (await page.getByTestId("join-code").textContent()) ?? undefined;
      orgSlug = (await page.locator("[data-org-slug]").getAttribute("data-org-slug")) ?? undefined;
      await page.getByTestId("wizard-continue").click();
      await expect(page.getByRole("heading", { level: 1, name: "Invite people" })).toBeVisible();
      await page.getByRole("button", { name: "Skip for now" }).click();
    } else {
      await page.getByRole("button", { name: "Skip for now" }).click();
    }
  }

  await expect(page.getByRole("heading", { level: 1, name: "Pick a starting layout" })).toBeVisible();
  await page.getByRole("radio", { name: /Overview/ }).check({ timeout: 20_000 });
  await page.getByTestId("wizard-continue").click();

  await expect(page.getByRole("heading", { level: 1, name: "You're all set" })).toBeVisible();
  await page.getByTestId("wizard-continue").click();
  await page.waitForURL(/\/w\/[a-z0-9-]+$/);
  const slug = new URL(page.url()).pathname.split("/")[2]!;
  await dismissTour(page);
  return { slug, joinCode, orgSlug };
}

/** Onboarding finishes by starting Pico's tour; close it so it doesn't cover the page. */
export async function dismissTour(page: Page) {
  const tour = page.getByRole("dialog").filter({ has: page.locator("#tour-title") });
  if (await tour.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await expect(tour).toBeHidden();
  }
}
