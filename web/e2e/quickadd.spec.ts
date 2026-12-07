// Codes when adding (docs/ux.md): `+area`, `@person`, and `!date` typed into quick add or the
// view's add field place, assign, and date the new task, previewed under the field as they are
// typed; a code that names nobody shows its error and creates nothing. The code being typed lists
// what it can name, narrowed as it grows, and picking an option completes it.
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
  const field = dialog.getByRole('combobox', { name: 'Task' });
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

  const field = page.getByRole('combobox', { name: 'New task', exact: true });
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
  const field = dialog.getByRole('combobox', { name: 'Task' });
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

test('quick add suggests people and areas for the code being typed', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  const seed = new Seed().area('Home').area('Work').person('Dad').person('Dave').person('Mum');
  await server.seed(seed.commands);
  await app.open();

  const dialog = await openQuickAdd(app, page, isMobile);
  const field = dialog.getByRole('combobox', { name: 'Task' });
  await expect(field).toBeFocused();
  await page.keyboard.type('Call ');
  await expect(field).toHaveAttribute('aria-expanded', 'false');

  // `@` lists every person and Unassigned; typing narrows the list.
  await page.keyboard.type('@');
  const people = dialog.getByRole('listbox', { name: 'People' });
  await expect(people.getByRole('option')).toHaveText(['Dad', 'Dave', 'Mum', 'Unassigned']);
  await expect(field).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.type('D');
  await expect(people.getByRole('option')).toHaveText(['Dad', 'Dave']);
  const dave = people.getByRole('option', { name: 'Dave', exact: true });
  if (isMobile) {
    await app.press(dave);
  } else {
    await page.keyboard.press('ArrowDown');
    await expect(dave).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
  }
  await expect(field).toHaveValue('Call @Dave ');
  await expect(field).toBeFocused();
  await expect(people).toHaveCount(0);

  // `+wo` narrows the areas to Work; picking it completes the code.
  await page.keyboard.type('+wo');
  const areas = dialog.getByRole('listbox', { name: 'Areas' });
  await expect(areas.getByRole('option')).toHaveText(['Work']);
  if (isMobile) await app.press(areas.getByRole('option', { name: 'Work', exact: true }));
  else await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Call @Dave +Work ');
  await expect(areas).toHaveCount(0);

  // Escape closes a list that opened again, not the dialog, and keeps the text.
  await page.keyboard.press('Backspace');
  await expect(areas.getByRole('option', { name: 'Work', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(areas).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(field).toHaveValue('Call @Dave +Work');
  await expect(field).toBeFocused();

  const submit = dialog.getByRole('button', { name: 'Add to Work', exact: true });
  if (isMobile) await app.press(submit);
  else await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(app.toast).toHaveText('Added “Call” to Work');
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'put',
      table: 'items',
      id: expect.any(String),
      values: expect.objectContaining({
        title: 'Call',
        parent_id: null,
        area_id: seed.id('Work'),
        assignee_id: seed.id('Dave'),
      }),
    });
});

test('the add field suggests areas for a + code', async ({ app, page, server, isMobile }) => {
  await server.seed(new Seed().area('Home').area('Work').commands);
  await app.open();

  const field = page.getByRole('combobox', { name: 'New task', exact: true });
  await app.press(field);
  await page.keyboard.type('Plan +');
  const areas = page.getByRole('listbox', { name: 'Areas' });
  for (const name of ['Inbox', 'Home', 'Work']) {
    await expect(areas.getByRole('option', { name, exact: true })).toBeVisible();
  }
  await page.keyboard.type('h');
  await expect(areas.getByRole('option')).toHaveText(['Home']);
  if (isMobile) await app.press(areas.getByRole('option', { name: 'Home', exact: true }));
  else await page.keyboard.press('Tab');
  await expect(field).toHaveValue('Plan +Home ');
  await expect(field).toBeFocused();
  await expect(areas).toHaveCount(0);
  await expect(field).toHaveAccessibleDescription(/Area:\s*Home/);

  // Escape first closes a list that opened again, then clears and leaves the field as before.
  await page.keyboard.press('Backspace');
  await expect(areas).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(areas).toHaveCount(0);
  await expect(field).toHaveValue('Plan +Home');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  await expect(field).not.toBeFocused();
});
