import { defineConfig, devices } from "@playwright/test";

/**
 * E2E journeys (§21) run against an already-running deployment with pre-provisioned sessions:
 *
 *   E2E_BASE_URL         e.g. http://localhost:3000 (web) — API/Supabase must be reachable from it
 *   E2E_USER_A_STORAGE   Playwright storageState JSON for user A (signed in; may or may not be onboarded)
 *   E2E_USER_B_STORAGE   storageState JSON for user B (a second account, used to join A's organisation)
 *
 * Without E2E_BASE_URL every spec is skipped, so `npx playwright test --list` works anywhere.
 * Create storage files with e.g. `npx playwright codegen --save-storage=a.json $E2E_BASE_URL/login`.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
