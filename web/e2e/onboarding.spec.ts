// Onboarding on a device that never opened the app: the welcome on a fresh database (and none on
// an existing one), the tour moving on as the user does each thing for real, the Getting started
// sheet with Show me, and one-time shortcut tips after pointer actions. Coach cards are non-modal
// dialogs named by their title.
import type { Locator, Page } from '@playwright/test';
import { GUIDE_STORAGE_KEY, parseProgress, type GuideProgress } from '../src/ui/guide.ts';
import { expect, test } from './fixtures.ts';
import { Seed } from './seed.ts';

test.use({ guide: 'fresh' });

/** The coach card titled `title`. */
function coach(page: Page, title: string): Locator {
  return page.getByRole('dialog', { name: title, exact: true });
}

/** Checks that the tour shows step `n` of 8, titled `title`, and returns its card. */
async function expectStep(page: Page, n: number, title: string): Promise<Locator> {
  const card = coach(page, title);
  await expect(card).toBeVisible();
  await expect(card.getByText(`Tour · ${n} of 8`, { exact: true })).toBeVisible();
  return card;
}

/** The guide progress this device stored, as the app reads it on the next load. */
async function storedProgress(page: Page): Promise<GuideProgress> {
  return parseProgress(await page.evaluate((key) => localStorage.getItem(key), GUIDE_STORAGE_KEY));
}

/** The Getting started sheet's "N of M explored" line, as [N, M]. */
async function exploredCount(line: Locator): Promise<[number, number]> {
  const [, explored, offered] = /^(\d+) of (\d+) explored$/.exec(await line.innerText()) ?? [];
  return [Number(explored), Number(offered)];
}

test('a fresh database offers the tour, which moves on as the user does each step', async ({
  app,
  page,
  isMobile,
}) => {
  await app.open('#/v/today');
  const welcome = coach(page, 'Welcome to LocalAction');
  await expect(welcome).toBeVisible();
  await expect(welcome).toHaveAttribute('aria-modal', 'false');
  await app.press(welcome.getByRole('button', { name: 'Start the tour' }));

  // The tour starts in Inbox, at the add field; adding a task there is step 1 done.
  await expect(app.title).toHaveText('Inbox');
  let card = await expectStep(page, 1, 'Add a task');
  const add = page.getByRole('combobox', { name: 'New task' });
  await add.fill('Buy milk');
  await add.press('Enter');
  await expect(app.row('Buy milk')).toBeVisible();
  card = await expectStep(page, 2, 'Nest rows');

  // Back and Next move by hand.
  await app.press(card.getByRole('button', { name: 'Back', exact: true }));
  card = await expectStep(page, 1, 'Add a task');
  await expect(card.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await app.press(card.getByRole('button', { name: 'Next', exact: true }));
  card = await expectStep(page, 2, 'Nest rows');
  await app.press(card.getByRole('button', { name: 'Next', exact: true }));
  await expectStep(page, 3, 'Row actions');

  // Opening a row's actions menu is step 3; the card waits while the menu is open.
  const row = app.row('Buy milk');
  await app.press(row.getByRole('button', { name: 'Actions for “Buy milk”', exact: true }));
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expectStep(page, 4, 'Search and commands');

  // Opening the palette is step 4.
  if (isMobile) await app.press(page.getByRole('button', { name: 'Search', exact: true }));
  else await page.keyboard.press('ControlOrMeta+k');
  const palette = app.dialog('Command palette');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  card = await expectStep(page, 5, 'Undo anything');

  // Ending the tour is for good: the device remembers it, and a reload shows no card.
  await app.press(card.getByRole('button', { name: 'End tour' }));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect
    .poll(() => storedProgress(page))
    .toMatchObject({
      welcomed: true,
      tour: null,
      explored: expect.arrayContaining(['capture', 'row-menu', 'palette']),
    });
  await page.reload();
  await expect(app.badge).toHaveText('Synced');
  await expect(app.row('Buy milk')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('an existing database is not interrupted, and Show me points a feature out', async ({
  app,
  page,
  server,
}) => {
  await server.seed(new Seed().task('Dentist').commands);
  await app.open();
  // The database already had rows, so the app answered the welcome itself.
  await expect.poll(() => storedProgress(page)).toMatchObject({ welcomed: true, tour: null });
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await app.palette('getting started', 'Getting started');
  const sheet = app.dialog('Getting started');
  await expect(sheet.getByRole('heading', { name: 'Basics' })).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Go further' })).toBeVisible();
  const line = sheet.getByText(/^\d+ of \d+ explored$/);
  const [explored, offered] = await exploredCount(line);
  expect(explored).toBeLessThan(offered);
  const dates = sheet
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: 'Show me: Dates', exact: true }) });
  await expect(dates.getByText('Not explored yet', { exact: true })).toHaveCount(1);

  // Show me closes the sheet and spotlights the feature where it lives.
  await app.press(dates.getByRole('button', { name: 'Show me: Dates', exact: true }));
  await expect(sheet).toHaveCount(0);
  const card = coach(page, 'Dates');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Give a row a date');
  await app.press(card.getByRole('button', { name: 'Got it' }));
  await expect(card).toHaveCount(0);

  // Shown counts as explored.
  await app.palette('getting started', 'Getting started');
  await expect(line).toHaveText(`${explored + 1} of ${offered} explored`);
  await expect(dates.getByText('Explored', { exact: true })).toHaveCount(1);
});

test('a pointer action teaches its shortcut once, and not with tips off', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  test.skip(isMobile, 'shortcut tips are for the keyboard layout');
  await server.seed(new Seed().task('Dentist').task('Taxes').task('Piano').commands);
  await app.open();
  const tip = page.locator('.toast-tip');

  // The first date set with the mouse names its key beside the toast's message.
  await app.rowMenu('Dentist', 'Set date…');
  await app.press(app.dialog('Set date').getByRole('button', { name: /^Today/ }));
  await expect(app.toast).toHaveText('Set “Dentist” to Today');
  await expect(tip).toHaveText('Tip: press d on a focused row');
  await expect(tip.locator('kbd')).toHaveText(['d']);

  // Once per shortcut.
  await app.rowMenu('Taxes', 'Set date…');
  await app.press(app.dialog('Set date').getByRole('button', { name: /^Today/ }));
  await expect(app.toast).toHaveText('Set “Taxes” to Today');
  await expect(tip).toHaveCount(0);

  // With tips off, an action whose shortcut was never tipped stays quiet too.
  await app.press((await app.nav()).getByRole('button', { name: 'Getting started', exact: true }));
  const sheet = app.dialog('Getting started');
  const tips = sheet.getByRole('checkbox', { name: 'Show shortcut tips' });
  await expect(tips).toBeChecked();
  await app.press(tips);
  await expect(tips).not.toBeChecked();
  await app.press(sheet.getByRole('button', { name: 'Close', exact: true }));
  await expect(sheet).toHaveCount(0);
  await app.rowMenu('Piano', 'Send to backlog');
  await expect(app.toast).toHaveText('Sent “Piano” to backlog');
  await expect(tip).toHaveCount(0);
  await expect
    .poll(() => storedProgress(page))
    .toMatchObject({ tips: false, tipped: ['date-set'] });
});
