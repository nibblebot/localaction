import { randomUUID } from 'node:crypto';
import { startEngine } from './engine.ts';
import { expect, openApp, test, waitForServiceWorker } from './fixtures.ts';

// Runs the real sync engine in the page (the app UI drives the same engine). The engine keeps its
// outbox in IndexedDB, so a write made offline survives an offline reload of the cached shell.
test('a write made offline survives a reload and syncs after reconnecting', async ({
  page,
  context,
  server,
}) => {
  await openApp(page, server);
  await waitForServiceWorker(page);
  await context.setOffline(true);
  await page.reload();

  const id = randomUUID();
  const title = `Written offline ${id.slice(0, 8)}`;
  await startEngine(page, server.token);
  await page.evaluate(
    ({ id, title }) =>
      window.engine.enqueue({ op: 'put', table: 'items', id, values: { kind: 'task', title } }),
    { id, title },
  );

  await page.reload();
  await startEngine(page, server.token);
  expect(
    await page.evaluate(
      (id) => [window.engine.tables.items[id]?.title, window.engine.status.pendingCount],
      id,
    ),
  ).toEqual([title, 1]);
  expect((await server.snapshot()).tables.items.map((item) => item.id)).not.toContain(id);

  await context.setOffline(false);
  await expect
    .poll(async () => (await server.snapshot()).tables.items.find((item) => item.id === id)?.title)
    .toBe(title);
  await expect.poll(() => page.evaluate(() => window.engine.status.pendingCount)).toBe(0);
});
