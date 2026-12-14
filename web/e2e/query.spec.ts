// Queries (docs/ux.md "Queries"): every view shows its query in the header's query bar; an edited
// query is a draft of the view that survives a reload and is reset, saved, or saved as a view; the
// Area and Person selects combine an area with a person; `/` and the palette reach queries too.
import type { Page } from '@playwright/test';
import type { AppDriver } from './app.ts';
import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

/** A day long past: open tasks dated then are overdue, so Today shows them. */
const PAST = '2020-01-02';

/** Two areas, two people, and tasks across them (plus one in Inbox and one unassigned). */
function household(): Seed {
  const seed = new Seed().area('Home').area('Work').person('Dad').person('Mom');
  const home = seed.id('Home');
  seed.task('Fix the sink', { area_id: home, assignee_id: seed.id('Dad'), date: PAST });
  seed.task('Mow the lawn', { area_id: home, assignee_id: seed.id('Mom'), date: PAST });
  seed.task('Call the plumber', { area_id: home, date: PAST });
  seed.task('File the report', {
    area_id: seed.id('Work'),
    assignee_id: seed.id('Dad'),
    date: PAST,
  });
  seed.task('Sort the post', { assignee_id: seed.id('Dad'), date: PAST });
  return seed;
}

const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);

const TASKS = [
  'Fix the sink',
  'Mow the lawn',
  'Call the plumber',
  'File the report',
  'Sort the post',
];

/** Checks that, of the seeded tasks, exactly `shown` are rows of the focused view. */
async function expectRows(app: AppDriver, shown: string[]): Promise<void> {
  for (const title of TASKS) {
    if (shown.includes(title)) await expect(app.row(title)).toBeVisible();
    else await expect(app.row(title)).toHaveCount(0);
  }
}

test('an edited query is a draft of the view: it reloads, resets, and saves', async ({
  app,
  page,
  server,
}) => {
  const seed = household();
  await server.seed(seed.commands);
  await app.open('#/v/today');
  const field = page.getByRole('textbox', { name: 'Query', exact: true });
  const today = 'status:open !..today group:area sort:date';
  await expect(field).toHaveValue(today);
  await expectRows(app, TASKS);

  // Dad's items in Home, keeping Today's own terms.
  await field.fill(`+Home @Dad ${today}`);
  await field.press('Enter');
  await expect.poll(() => hash(page)).toMatch(/^#\/v\/today\/q\//);
  await expectRows(app, ['Fix the sink']);
  await expect(page.locator('.pane-header .eyebrow')).toHaveText('Edited view');
  await expect(app.title).toHaveText('Today');
  await expect(field).toHaveValue(`+Home @Dad ${today}`);

  // A draft is a route: it survives a reload.
  await page.reload();
  await expect(app.badge).toHaveText('Synced');
  await expect.poll(() => hash(page)).toMatch(/^#\/v\/today\/q\//);
  await expect(field).toHaveValue(`+Home @Dad ${today}`);
  await expectRows(app, ['Fix the sink']);

  // A query naming nobody says so under the field and changes nothing; Escape puts it back.
  await field.fill('@Nobody');
  await field.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('No person named “Nobody”');
  await expect(page.getByText('No person named “Nobody”')).toBeVisible();
  await expectRows(app, ['Fix the sink']);
  await field.press('Escape');
  await expect(field).toHaveValue(`+Home @Dad ${today}`);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');

  // Reset returns to the saved view; Back returns to the draft.
  await app.press(page.getByRole('button', { name: 'Reset', exact: true }));
  await expect.poll(() => hash(page)).toBe('#/v/today');
  await expect(field).toHaveValue(today);
  await expectRows(app, TASKS);
  await page.goBack();
  await expect.poll(() => hash(page)).toMatch(/^#\/v\/today\/q\//);
  await expectRows(app, ['Fix the sink']);

  // Save writes the draft into the saved view.
  await app.press(page.getByRole('button', { name: 'Save', exact: true }));
  await expect(app.toast).toHaveText('Updated view “Today”');
  await expect.poll(() => hash(page)).toBe('#/v/today');
  await expect(page.locator('.pane-header .eyebrow')).toHaveCount(0);
  await expect(field).toHaveValue(`+Home @Dad ${today}`);
  await expectRows(app, ['Fix the sink']);
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'patch',
      table: 'views',
      id: 'today',
      values: {
        scope: { type: 'area', id: seed.id('Home') },
        filter: { assignee: [seed.id('Dad')], status: ['open'], date: { to: 'today' } },
      },
    });
});

test('the Area and Person selects combine an area with a person', async ({ app, page, server }) => {
  const seed = household();
  await server.seed(seed.commands);
  await app.open(`#/p/${seed.id('Dad')}`);
  const field = page.getByRole('textbox', { name: 'Query', exact: true });
  const area = page.getByRole('combobox', { name: 'Area', exact: true });
  const person = page.getByRole('combobox', { name: 'Person', exact: true });
  const terms = 'status:open,backlog group:area sort:date';
  await expect(field).toHaveValue(`@Dad ${terms}`);
  await expect(area).toHaveValue('any');
  await expect(person).toHaveValue(`person:${seed.id('Dad')}`);
  await expectRows(app, ['Fix the sink', 'File the report', 'Sort the post']);

  await area.selectOption({ label: 'Home' });
  await expect.poll(() => hash(page)).toMatch(new RegExp(`^#/p/${seed.id('Dad')}/q/`));
  await expect(field).toHaveValue(`+Home @Dad ${terms}`);
  await expectRows(app, ['Fix the sink']);
  // The draft keeps Dad's link the current page in the navigation.
  if (!app.mobile) {
    const dad = (await app.nav()).getByRole('link', { name: /^Dad\b/ });
    await expect(dad).toHaveAttribute('aria-current', 'page');
  }

  await person.selectOption({ label: 'Mom' });
  await expect(field).toHaveValue(`+Home @Mom ${terms}`);
  await expectRows(app, ['Mow the lawn']);

  await person.selectOption({ label: 'Unassigned' });
  await expect(field).toHaveValue(`+Home @none ${terms}`);
  await expectRows(app, ['Call the plumber']);

  await person.selectOption({ label: 'Anyone' });
  await area.selectOption({ label: 'Inbox' });
  await expect(field).toHaveValue(`+inbox ${terms}`);
  await expectRows(app, ['Sort the post']);
});

test('`/` and the palette edit queries, and Save as view keeps a query', async ({
  app,
  page,
  server,
}) => {
  const seed = household();
  await server.seed(seed.commands);
  await app.open();
  const field = page.getByRole('textbox', { name: 'Query', exact: true });
  const inbox = '+inbox status:open,backlog group:status';
  await expect(field).toHaveValue(inbox);

  // `/` focuses the field with its text selected.
  await page.keyboard.press('/');
  await expect(field).toBeFocused();
  await expect(field).toHaveJSProperty('selectionStart', 0);
  await expect(field).toHaveJSProperty('selectionEnd', inbox.length);
  await field.press('Escape');
  await expect(field).not.toBeFocused();

  // The palette's Edit query does the same.
  await app.palette('edit query', /^Edit query/);
  await expect(field).toBeFocused();
  await field.press('Escape');

  // Typed text that parses as a query opens it on its own.
  if (app.mobile) await app.press(page.getByRole('button', { name: 'Search', exact: true }));
  else await page.keyboard.press('ControlOrMeta+k');
  const palette = app.dialog('Command palette');
  await palette.getByRole('combobox', { name: 'Command' }).fill('@Dad');
  await app.press(palette.getByRole('option', { name: /^Query: “@Dad”/ }));
  await expect(palette).toHaveCount(0);
  await expect.poll(() => hash(page)).toMatch(/^#\/q\//);
  await expect(app.title).toHaveText('Query');
  await expect(field).toHaveValue('@Dad');
  await expectRows(app, ['Fix the sink', 'File the report', 'Sort the post']);

  // Save as view… creates a saved view from the query and opens it.
  await expect(page.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
  await app.press(page.getByRole('button', { name: 'Save as view…', exact: true }));
  const editor = app.dialog('New view');
  await expect(editor.getByRole('textbox', { name: 'Name' })).toHaveValue('Query');
  await editor.getByRole('textbox', { name: 'Name' }).fill('Dad');
  await app.press(editor.getByRole('button', { name: 'Create view' }));
  await expect(app.title).toHaveText('Dad');
  await expect.poll(() => hash(page)).toMatch(/^#\/v\/[^/]+$/);
  await expect(field).toHaveValue('@Dad');
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'put',
      table: 'views',
      id: expect.any(String),
      values: expect.objectContaining({
        name: 'Dad',
        scope: { type: 'all' },
        filter: { assignee: [seed.id('Dad')] },
      }),
    });
});
