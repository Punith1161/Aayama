import { expect, test, type Browser } from "@playwright/test";
import { BASE_URL, USER_A, USER_B, dismissTour, onboard, skipReason, unique } from "./helpers";

/** The five core journeys from §21. Serial: later journeys reuse the workspace/org created earlier. */
test.describe.configure({ mode: "serial" });

const state: { personalSlug?: string; officeSlug?: string; orgName?: string; joinCode?: string } = {};

async function asUser(browser: Browser, storage: string) {
  const ctx = await browser.newContext({ storageState: storage, baseURL: BASE_URL });
  return { ctx, page: await ctx.newPage() };
}

test.describe("core journeys", () => {
  test.skip(!BASE_URL || !USER_A, skipReason.userA);

  test("1. onboard and create a workspace", async ({ browser }) => {
    const { ctx, page } = await asUser(browser, USER_A!);
    const name = unique("E2E Home");
    const { slug } = await onboard(page, { template: "Personal", name });
    state.personalSlug = slug;
    await expect(page).toHaveTitle(new RegExp(name));
    await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();
    await ctx.close();
  });

  test("2. join an organisation with a code", async ({ browser }) => {
    test.skip(!USER_B, skipReason.users);
    const a = await asUser(browser, USER_A!);
    state.orgName = unique("E2E Org");
    const { slug, joinCode, orgSlug } = await onboard(a.page, { template: "Office / Team", name: unique("E2E Office"), createOrg: state.orgName });
    state.officeSlug = slug;
    expect(joinCode).toMatch(/^[A-Z]{3}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(orgSlug).toBeTruthy();

    // The onboarding code grants no workspaces, so create one that grants the new office workspace.
    await a.page.goto(`/o/${orgSlug}/members`);
    await a.page.getByRole("button", { name: "New code" }).click();
    const dialog = a.page.getByRole("dialog", { name: "Create a join code" });
    await dialog.getByRole("checkbox").first().click();
    await dialog.getByRole("button", { name: "Create code" }).click();
    state.joinCode = (await a.page.getByTestId("join-code").textContent()) ?? joinCode;
    await a.ctx.close();

    const b = await asUser(browser, USER_B!);
    await b.page.goto(`/join/${state.joinCode}`);
    await expect(b.page.getByLabel(`Preview: ${state.orgName}`)).toBeVisible();
    await b.page.getByRole("button", { name: /Join organisation|Request to join/ }).click();
    await expect(b.page.getByRole("heading", { level: 1, name: new RegExp(`Welcome to ${state.orgName}|Request sent`) })).toBeFocused();
    await b.ctx.close();
  });

  test("3. create a project and assign an owner", async ({ browser }) => {
    test.skip(!state.officeSlug, "needs the organisation workspace from journey 2");
    const { ctx, page } = await asUser(browser, USER_A!);
    await page.goto(`/w/${state.officeSlug}/projects`);
    await dismissTour(page);
    await page.getByRole("button", { name: /New project|Create a project/ }).first().click();
    const name = unique("E2E Project");
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Create project" }).click();
    await page.waitForURL(new RegExp(`/w/${state.officeSlug}/projects/[a-z0-9-]+`));
    await page.goto(`${page.url()}/members`);
    await page.locator("#pm-add").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: "Make owner" }).first().click();
    await page.getByRole("button", { name: "Transfer ownership" }).click();
    await expect(page.getByRole("button", { name: "Make owner" })).toHaveCount(1); // previous owner is now a lead
    await ctx.close();
  });

  test("4. customise the dashboard and reload", async ({ browser }) => {
    test.skip(!state.personalSlug, "needs the workspace from journey 1");
    const { ctx, page } = await asUser(browser, USER_A!);
    await page.goto(`/w/${state.personalSlug}`);
    await dismissTour(page);
    await page.getByRole("button", { name: "Customize" }).click();
    const remove = page.getByRole("button", { name: /^Remove / }).first();
    const widget = ((await remove.getAttribute("aria-label")) ?? "").replace(/^Remove /, "");
    await remove.click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Customize" })).toBeVisible();
    await expect(page.getByRole("region", { name: widget, exact: true })).toHaveCount(0);

    // Add it back from the Add widget dialog; autosave keeps it across a reload.
    await page.getByRole("button", { name: "Customize" }).click();
    await page.getByRole("button", { name: "Add widget" }).click();
    await page.getByRole("button", { name: `Add ${widget}`, exact: true }).click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await expect(page.getByRole("region", { name: widget, exact: true })).toHaveCount(1);
    await ctx.close();
  });

  test("5. enable and disable a module; nav and widgets follow", async ({ browser }) => {
    test.skip(!state.personalSlug, "needs the workspace from journey 1");
    const { ctx, page } = await asUser(browser, USER_A!);
    const nav = page.getByRole("navigation", { name: "Workspace" });
    await page.goto(`/w/${state.personalSlug}/settings/modules`);
    await dismissTour(page);
    const toggle = page.getByRole("switch", { name: "Projects" });
    if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(nav.getByRole("link", { name: "Projects" })).toBeVisible();

    await toggle.click();
    const disableAll = page.getByRole("button", { name: "Disable all" });
    if (await disableAll.isVisible().catch(() => false)) await disableAll.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(nav.getByRole("link", { name: "Projects" })).toHaveCount(0);
    await page.goto(`/w/${state.personalSlug}`);
    await expect(page.locator('[aria-label="Active projects"], [aria-label="My projects"]')).toHaveCount(0);

    await page.goto(`/w/${state.personalSlug}/settings/modules`);
    await page.getByRole("switch", { name: "Projects" }).click();
    await expect(nav.getByRole("link", { name: "Projects" })).toBeVisible();
    await ctx.close();
  });
});
