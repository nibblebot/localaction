// The suite's `test`: every test gets its own server (fresh database and token, see server.ts), and
// `baseURL` points at it, so `page.goto('/')` opens that server's app.
import { test as base, type Page } from '@playwright/test';
import { startServer, type E2EServer } from './server.ts';

export { expect } from '@playwright/test';

export const test = base.extend<{ server: E2EServer }>({
  // Playwright reads a fixture's dependencies from this pattern; the server needs none.
  // oxlint-disable-next-line no-empty-pattern
  server: async ({}, use, testInfo) => {
    const server = await startServer();
    try {
      await use(server);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('server.log', { body: server.log(), contentType: 'text/plain' });
      }
      await server.stop();
    }
  },
  baseURL: async ({ server }, use) => {
    await use(server.url);
  },
});

/** Opens the app with the `#token=` fragment, as the URL `serve` prints does. */
export async function openApp(page: Page, server: E2EServer): Promise<void> {
  await page.goto(`/#token=${server.token}`);
}

/** Waits until the service worker has installed, precached the shell, and controls the page. */
export async function waitForServiceWorker(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}
