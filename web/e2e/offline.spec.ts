import { expect, openApp, test, waitForServiceWorker } from './fixtures.ts';

test('after one online visit the app shell loads from the service worker offline', async ({
  page,
  context,
  server,
}) => {
  await openApp(page, server);
  await waitForServiceWorker(page);

  await context.setOffline(true);
  const reload = await page.reload();
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(page).toHaveTitle('LocalAction');
  await expect(page.locator('#root > *').first()).toBeVisible();

  // Any path navigates to the shell; the client routes itself.
  const deep = await page.goto('/some/client/route');
  expect(deep?.fromServiceWorker()).toBe(true);
  await expect(page.locator('#root > *').first()).toBeVisible();

  // The API is never answered from the cache.
  const health = () =>
    page.evaluate(() =>
      fetch('/api/v1/health').then(
        (res) => res.status,
        () => 'network error',
      ),
    );
  expect(await health()).toBe('network error');
  await context.setOffline(false);
  expect(await health()).toBe(200);
});

test('activating the worker deletes the caches of other builds', async ({ page, server }) => {
  // A page that never registers the worker, to seed caches as an earlier build would have left.
  await page.goto('/manifest.webmanifest');
  await page.evaluate(async () => {
    await caches.open('localaction-earlier-build');
    await caches.open('another-app');
  });

  await openApp(page, server);
  await waitForServiceWorker(page);
  const keys = await page.evaluate(() => caches.keys());
  expect(keys.sort()).toEqual(['another-app', expect.stringMatching(/^localaction-[0-9a-f]{16}$/)]);
});
