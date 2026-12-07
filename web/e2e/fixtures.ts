// The suite's `test`: every test gets its own server (fresh database and token, see server.ts),
// `baseURL` points at it, and `app` drives the client the way the project's user does — keyboard,
// palette, and pointer on desktop, taps on the Android device. Onboarding stays out of the way
// unless a spec asks for a device that never opened the app (`guide`).
import { test as base, type Page } from '@playwright/test';
import { DEFAULT_PROGRESS, GUIDE_STORAGE_KEY, serializeProgress } from '../src/ui/guide.ts';
import { AppDriver } from './app.ts';
import { startServer, type E2EServer } from './server.ts';

export { expect } from '@playwright/test';

/**
 * The onboarding guide's state on the device: `quiet` (the default) is a device that answered the
 * welcome long ago and turned shortcut tips off, so journeys about other things never meet a coach
 * card or a tip; `fresh` is a device that never opened the app (onboarding.spec.ts).
 */
export type GuideState = 'quiet' | 'fresh';

const QUIET_GUIDE = serializeProgress({ ...DEFAULT_PROGRESS, welcomed: true, tips: false });

export const test = base.extend<{ server: E2EServer; app: AppDriver; guide: GuideState }>({
  guide: ['quiet', { option: true }],
  // Every page load starts from the guide state: the progress is in `localStorage` before the
  // app's scripts read it (on reloads too, so a quiet journey stays quiet).
  page: async ({ page, guide }, use) => {
    if (guide === 'quiet') {
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
        key: GUIDE_STORAGE_KEY,
        value: QUIET_GUIDE,
      });
    }
    await use(page);
  },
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
  app: async ({ page, server, isMobile }, use) => {
    await use(new AppDriver(page, server, isMobile));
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
