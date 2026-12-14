import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

// Done items (docs/ux.md "The focused view"): a completed row leaves the view it was in, Show done
// brings done rows back as a draft of the view and a second press puts the view back, and the
// Logbook lists every done row, most recently completed first. A done task opens with its subtasks.
const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);

test('done rows step aside, Show done brings them back, and the Logbook lists them', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  const seed = new Seed().area('Home');
  const home = seed.id('Home');
  seed.task('Fix the gate', { area_id: home, status: 'done' });
  seed.task('Buy hinges', { parent_id: seed.id('Fix the gate'), status: 'done' });
  seed.task('Paint the fence', { area_id: home });
  seed.task('Call mom', { status: 'done' });
  await server.seed(seed.commands);
  await app.open(`#/a/${home}`);

  const toggle = page.getByRole('button', { name: 'Show done', exact: true });
  await expect(app.row('Paint the fence')).toBeVisible();
  await expect(app.row('Fix the gate')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  // Show done: a draft of the area with a Done group; pressing again is the area itself.
  await app.press(toggle);
  await expect.poll(() => hash(page)).toMatch(new RegExp(`^#/a/${home}/q/`));
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  if (!isMobile) await expect(toggle).toBeFocused();
  await expect(page.getByRole('heading', { name: /^Done/ })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Complete “Fix the gate”' })).toBeChecked();
  await app.press(toggle);
  await expect.poll(() => hash(page)).toBe(`#/a/${home}`);
  await expect(app.row('Fix the gate')).toHaveCount(0);

  // Completing a row takes it out of the area.
  await app.rowMenu('Paint the fence', 'Complete');
  await expect(app.toast).toHaveText('Completed “Paint the fence”');
  await expect(app.row('Paint the fence')).toHaveCount(0);

  // The Logbook: done rows by area (Inbox first), the latest completion first, subtasks nested.
  await app.press((await app.nav()).getByRole('link', { name: 'Logbook' }));
  await expect(app.title).toHaveText('Logbook');
  await expect(app.row('Paint the fence')).toBeVisible();
  const titles = await page
    .getByRole('treeitem')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));
  expect(titles).toEqual(['Call mom', 'Paint the fence', 'Fix the gate', 'Buy hinges']);
  await expect(toggle).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'New task' })).toHaveCount(0);

  // A done task opens with every subtask, done ones included.
  if (isMobile) await app.rowMenu('Fix the gate', 'Open');
  else await app.rowKey('Fix the gate', 'o');
  await expect(page.getByRole('textbox', { name: 'Task title' })).toHaveValue('Fix the gate');
  await expect(app.row('Buy hinges').getByRole('checkbox')).toBeChecked();

  // Showing and hiding wrote nothing; only the completion reached the server.
  await expect
    .poll(() => appCommands(server))
    .toEqual([
      { op: 'patch', table: 'items', id: seed.id('Paint the fence'), values: { status: 'done' } },
    ]);
});

test('the palette shows and hides done items', async ({ app, page, server, isMobile }) => {
  test.skip(isMobile, 'the toggle button is the touch path, covered above');
  await server.seed(new Seed().task('Call mom', { status: 'done' }).task('Buy milk').commands);
  await app.open();
  await expect(app.row('Call mom')).toHaveCount(0);

  await app.palette('show done', 'Show done items');
  await expect.poll(() => hash(page)).toMatch(/^#\/v\/inbox\/q\//);
  await expect(app.row('Call mom').getByRole('checkbox')).toBeChecked();

  await app.palette('hide done', 'Hide done items');
  await expect.poll(() => hash(page)).toBe('#/v/inbox');
  await expect(app.row('Call mom')).toHaveCount(0);
});
