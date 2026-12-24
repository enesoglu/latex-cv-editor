import { defineConfig } from '@playwright/test';

/**
 * End-to-end suite. The server is not started by Playwright: `npm run e2e`
 * (test/e2e/run.mjs) builds the app, starts `vite preview` on port 5230,
 * runs this config against it, and stops the server afterwards.
 */
export default defineConfig({
  testDir: './test/e2e',
  outputDir: './test-results',
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5230',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
