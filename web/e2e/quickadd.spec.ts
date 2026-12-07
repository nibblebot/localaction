// Codes when adding (docs/ux.md): `+area`, `@person`, and `!date` typed into quick add or the
// view's add field place, assign, and date the new task, previewed under the field as they are
// typed; a code that names nobody shows its error and creates nothing.
import type { Page } from '@playwright/test';
import type { AppDriver } from './app.ts';
import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

/** The viewer's local day `offset` days from today, `YYYY-MM-DD`. */
function localDay(page: Page, offset = 0): Promise<string> {
  return page.evaluate((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, offset);
}

/** Opens quick add: `q` on desktop, the thumb bar's Quick add on the device. */
async function openQuickAdd(app: AppDriver, page: Page, mobile: boolean) {
  if (mobile) await app.press(page.getByRole('button', { name: 'Quick add', exact: true }));
  else await page.keyboard.press('q');
  return app.dialog('Quick add to Inbox');
}

test('quick add places, assigns, and dates a task from its codes', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  const seed = new Seed().area('Home').person('Dad');
  await server.seed(seed.commands);
  await app.open();
  const tomorrow = await localDay(page, 1);

  const dialog = await openQuickAdd(app, page, isMobile);
  const field = dialog.getByRole('textbox', { name: 'Task' });
  await field.fill('Buy milk +Home @Dad !tomorrow');
  await expect(field).toHaveAttribute('aria-invalid', 'false');
  await expect(field).toHaveAccessibleDescription(
    /Area:\s*Home\s*Assignee:\s*Dad\s*Date:\s*Tomorrow/,
  );
  const submit = dialog.getByRole('button', { name: 'Add to Home', exact: true });
  if (isMobile) await app.press(submit);
  else await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(app.toast).toHaveText('Added “Buy milk” to Home');
  // Quick add started in Inbox; the +Home code put the task in Home instead.
  await expect(app.row('Buy milk')).toHaveCount(0);

  await app.go(`#/a/${seed.id('Home')}`);
  const row = app.row('Buy milk');
  await expect(row.getByRole('button', { name: /^Date: / })).toHaveText('Tomorrow');
  await expect(row.getByRole('button', { name: 'Assigned to Dad', exact: true })).toBeVisible();

  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'put',
      table: 'items',
      id: expect.any(String),
      values: expect.objectContaining({
        title: 'Buy milk',
        parent_id: null,
        area_id: seed.id('Home'),
        assignee_id: seed.id('Dad'),
        date: tomorrow,
      }),
    });
});

test('the add field dates a task with a relative date code', async ({ app, page, server }) => {
  await server.seed(new Seed().area('Home').person('Dad').commands);
  await app.open();
  const inThreeDays = await localDay(page, 3);

  const field = page.getByRole('textbox', { name: 'New task', exact: true });
  await app.press(field);
  await field.fill('Call plumber !+3 days');
  await expect(field).toHaveAccessibleDescription(/Date:/);
  await field.press('Enter');
  await expect(field).toHaveValue('');
  await expect(field).not.toHaveAttribute('aria-describedby');
  await expect(app.row('Call plumber').getByRole('button', { name: /^Date: / })).toBeVisible();

  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'put',
      table: 'items',
      id: expect.any(String),
      values: expect.objectContaining({
        title: 'Call plumber',
        parent_id: null,
        area_id: null,
        date: inThreeDays,
      }),
    });
});

test('a code that names nobody shows its error and creates nothing', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  await server.seed(new Seed().area('Home').person('Dad').commands);
  await app.open();

  const dialog = await openQuickAdd(app, page, isMobile);
  const field = dialog.getByRole('textbox', { name: 'Task' });
  await field.fill('Call mum @Nobody');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('No person named “Nobody”');
  if (isMobile) await app.press(dialog.getByRole('button', { name: 'Add to Inbox', exact: true }));
  else await page.keyboard.press('Enter');

  await expect(app.toast).toHaveText('No person named “Nobody”');
  await expect(dialog).toBeVisible();
  await expect(field).toHaveValue('Call mum @Nobody');
  await expect(field).toBeFocused();
  expect(await appCommands(server)).toEqual([]);
});
