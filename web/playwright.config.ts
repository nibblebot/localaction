import { defineConfig, devices } from '@playwright/test';

// End-to-end suite against the real binary: global setup builds the web client and `localaction`
// with it embedded; each test starts its own server on an OS-allocated port with a throwaway
// database (e2e/fixtures.ts). The browser is Playwright's chromium: `bunx playwright install
// chromium` in `web/` once per machine.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'android', use: { ...devices['Pixel 7'] } },
  ],
});
