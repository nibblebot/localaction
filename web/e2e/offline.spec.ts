import type { Page } from '@playwright/test';
import { AppDriver } from './app.ts';
import { expect, openApp, test, waitForServiceWorker } from './fixtures.ts';
import { Seed } from './seed.ts';

/** Waits until the sync engine has written the snapshot at `cursor` to its IndexedDB cache. */
async function waitForCache(page: Page, cursor: number): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<unknown>((resolve, reject) => {
            const open = indexedDB.open('localaction');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const get = db.transaction('meta').objectStore('meta').get('cursor');
              get.onsuccess = () => {
                db.close();
                resolve(get.result);
              };
            };
          }),
      ),
    )
    .toBeGreaterThanOrEqual(cursor);
}

/** Adds a task through quick add: `q` on desktop, the Quick add thumb button on the device. */
async function quickAdd(app: AppDriver, title: string): Promise<void> {
  if (app.mobile) await app.press(app.page.getByRole('button', { name: 'Quick add', exact: true }));
  else await app.page.keyboard.press('q');
  const dialog = app.dialog('Quick add to Inbox');
  await dialog.getByRole('combobox', { name: 'Task' }).fill(title);
  await app.press(dialog.getByRole('button', { name: 'Add to Inbox' }));
  await expect(app.row(title)).toBeVisible();
}

test('after one online visit the app shell loads from the service worker offline', async ({
  app,
  page,
  context,
}) => {
  await app.open();
  await waitForServiceWorker(page);

  await context.setOffline(true);
  const reload = await page.reload();
  expect(reload?.fromServiceWorker()).toBe(true);
  await expect(page).toHaveTitle('LocalAction');
  await expect(app.title).toHaveText('Inbox');
  await expect(app.badge).toHaveText('Offline');

  // Any path navigates to the shell; the client routes itself.
  const deep = await page.goto('/some/client/route#/v/today');
  expect(deep?.fromServiceWorker()).toBe(true);
  await expect(app.title).toHaveText('Today');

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

test('an edit made offline shows as pending and syncs after reconnecting', async ({
  app,
  page,
  context,
  server,
}) => {
  const seed = new Seed().task('Call mom');
  await server.seed(seed.commands);
  await app.open();

  await context.setOffline(true);
  await expect(app.badge).toHaveText('Offline');
  if (app.mobile) await app.press(page.getByRole('checkbox', { name: 'Complete “Call mom”' }));
  else await app.rowKey('Call mom', 'Space');
  await expect(app.row('Call mom').getByRole('checkbox')).toBeChecked();
  await quickAdd(app, 'Buy bread');
  await expect(app.badge).toHaveText('Offline · 2 pending');
  for (const title of ['Call mom', 'Buy bread']) {
    await expect(app.row(title).getByRole('img', { name: 'Waiting to sync' })).toBeVisible();
  }
  const before = (await server.snapshot()).tables.items;
  expect(before.map((item) => [item.title, item.status])).toEqual([['Call mom', 'open']]);

  await context.setOffline(false);
  await expect(app.badge).toHaveText('Synced');
  await expect(page.getByRole('img', { name: 'Waiting to sync' })).toHaveCount(0);
  const after = (await server.snapshot()).tables.items;
  expect(after.map((item) => [item.title, item.status]).sort()).toEqual([
    ['Buy bread', 'open'],
    ['Call mom', 'done'],
  ]);
});

test('an installed launch with no network opens from the service worker and accepts a write', async ({
  app,
  page,
  context,
  server,
  isMobile,
}) => {
  await server.seed(new Seed().task('Water plants').commands);
  // The visit that installs: the worker precaches the shell, the engine caches the data.
  await app.open();
  await waitForServiceWorker(page);
  await waitForCache(page, (await server.snapshot()).cursor);
  await page.close();

  // Launching the installed app opens the manifest's start_url, here with no network at all.
  await context.setOffline(true);
  const launched = await context.newPage();
  const response = await launched.goto('/');
  expect(response?.fromServiceWorker()).toBe(true);
  const installed = new AppDriver(launched, server, isMobile);
  await expect(installed.badge).toHaveText('Offline');
  await expect(installed.row('Water plants')).toBeVisible();

  await quickAdd(installed, 'Repot fern');
  await expect(installed.badge).toHaveText('Offline · 1 pending');
  expect((await server.snapshot()).tables.items.map((item) => item.title)).toEqual([
    'Water plants',
  ]);

  await context.setOffline(false);
  await expect(installed.badge).toHaveText('Synced');
  expect((await server.snapshot()).tables.items.map((item) => item.title).sort()).toEqual([
    'Repot fern',
    'Water plants',
  ]);
});
