import { expect, test } from './fixtures.ts';
import { Seed } from './seed.ts';

// The primary flows with the keyboard alone, and a visible focus indicator wherever focus lands.
test('primary flows work from the keyboard alone with a visible focus ring', async ({
  app,
  page,
  server,
}) => {
  await server.seed(new Seed().task('Alpha').task('Beta').commands);
  await app.open();
  const key = (keys: string) => page.keyboard.press(keys);

  // Add from the view's add field.
  await key('n');
  const add = page.getByRole('combobox', { name: 'New task' });
  await app.expectFocusRing(add);
  await page.keyboard.type('Gamma');
  await key('Enter');
  await expect(app.row('Gamma')).toBeVisible();
  await app.expectFocusRing(add);
  await key('Escape');
  await expect(add).not.toBeFocused();

  // Walk the outline.
  await key('ArrowDown');
  await app.expectFocusRing(app.row('Alpha'));
  await key('ArrowDown');
  await app.expectFocusRing(app.row('Beta'));
  await key('End');
  await app.expectFocusRing(app.row('Gamma'));
  await key('Home');
  await app.expectFocusRing(app.row('Alpha'));

  // Complete in place: the row moves to the Done group and keeps focus.
  await key('Space');
  await expect(app.row('Alpha').getByRole('checkbox')).toBeChecked();
  await app.expectFocusRing(app.row('Alpha'));

  // The palette acts on the focused row, then hands focus back.
  await key('Home');
  await app.expectFocusRing(app.row('Beta'));
  await key('ControlOrMeta+k');
  await app.expectFocusRing(page.getByRole('combobox', { name: 'Command' }));
  await page.keyboard.type('send to backlog');
  await key('Enter');
  await expect(app.row('Beta')).toContainText('Backlog');
  await app.expectFocusRing(app.row('Beta'));

  // The row menu: arrow keys move through it, Escape returns to the row.
  await key('Shift+F10');
  const items = page.getByRole('menu').getByRole('menuitem');
  await app.expectFocusRing(items.nth(0));
  await key('ArrowDown');
  await app.expectFocusRing(items.nth(1));
  await key('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await app.expectFocusRing(app.row('Beta'));

  // Rename in place, saved with Escape.
  await key('F2');
  await app.expectFocusRing(app.row('Beta').getByRole('textbox', { name: 'Title' }));
  await page.keyboard.type(' later');
  await key('Escape');
  await app.expectFocusRing(app.row('Beta later'));

  // Help and quick add are dialogs that give focus back when they close.
  await key('?');
  await expect(app.dialog('Keyboard shortcuts')).toBeVisible();
  await key('Escape');
  await app.expectFocusRing(app.row('Beta later'));
  await key('q');
  await app.expectFocusRing(
    app.dialog('Quick add to Inbox').getByRole('combobox', { name: 'Task' }),
  );
  await page.keyboard.type('Delta');
  await key('Enter');
  await expect(app.row('Delta')).toBeVisible();
  await app.expectFocusRing(app.row('Beta later'));

  // Undo the quick add.
  await key('ControlOrMeta+z');
  await expect(app.row('Delta')).toHaveCount(0);
});

test('Enter on a renamed row only saves; on rows being added it chains', async ({
  app,
  page,
  server,
}) => {
  await server.seed(new Seed().task('Alpha').commands);
  await app.open();
  const titles = () =>
    page
      .getByRole('treeitem')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));

  // Renaming an existing row: Enter saves and returns to the row, adding nothing.
  await app.rowKey('Alpha', 'Enter');
  await expect(app.row('Alpha').getByRole('textbox', { name: 'Title' })).toBeFocused();
  await page.keyboard.type(' one');
  await page.keyboard.press('Enter');
  await expect(app.row('Alpha one')).toBeFocused();
  await expect.poll(titles).toEqual(['Alpha one']);

  // Adding rows: each Enter starts the next one, and Enter on the empty last row ends the run.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Beta');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Gamma');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect.poll(titles).toEqual(['Alpha one', 'Beta', 'Gamma', 'Untitled']);

  // Renaming one of the new rows later saves only.
  await app.rowKey('Beta', 'F2');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await expect(app.row('Beta!')).toBeFocused();
  await expect.poll(titles).toEqual(['Alpha one', 'Beta!', 'Gamma', 'Untitled']);

  // Backspace on an emptied new row lands in the row above: an existing row there is a rename, so
  // Enter only saves.
  await app.rowKey('Gamma', 'Shift+Enter');
  await page.keyboard.press('Backspace');
  await expect(app.row('Gamma').getByRole('textbox', { name: 'Title' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(app.row('Gamma')).toBeFocused();
  await expect.poll(titles).toEqual(['Alpha one', 'Beta!', 'Gamma', 'Untitled']);

  // A row added in the same run keeps the run going.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Delta');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await expect(app.row('Delta').getByRole('textbox', { name: 'Title' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect
    .poll(titles)
    .toEqual(['Alpha one', 'Beta!', 'Gamma', 'Delta', 'Untitled', 'Untitled']);
});

test('every Tab stop shows a visible focus ring', async ({ app, page, server }) => {
  await server.seed(new Seed().area('Home').person('Ada').task('Alpha').task('Beta').commands);
  await app.open();
  // Tab from the top of the page until focus leaves the document (to the browser's own UI).
  const seen: string[] = [];
  for (;;) {
    await page.keyboard.press('Tab');
    const id = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      return `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim()}`;
    });
    if (id === null) break;
    expect(seen, 'Tab must not revisit a stop before leaving the page').not.toContain(id);
    seen.push(id);
    await app.expectFocusRing(page.locator(':focus'));
  }
  // The walk crossed the outline (one stop, its first row) and the add field.
  expect(seen).toEqual(expect.arrayContaining(['li Alpha', 'input New task']));
  expect(seen).not.toContain('li Beta');
});
