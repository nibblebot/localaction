// One journey per registry action (contract §10): seeded server state, the action performed
// through the UI the way its user reaches it, what the user then sees, and — checked
// against the registry entry — the command that reached the server.
//
// Desktop goes through shortcuts, the palette, and the row menu (pointer or Shift+F10); the
// Android device goes through taps: the row (or header) menu, the drawer, and the thumb bar.
import type { Page } from '@playwright/test';
import type { ActionId } from '../src/actions/index.ts';
import type { AppDriver } from './app.ts';
import { expect, test } from './fixtures.ts';
import { png, redBlue, RED } from './images.ts';
import { expectCommand, REGISTRY, type Expected } from './registry.ts';
import { Seed } from './seed.ts';

interface Journey {
  /** How the action is reached, for the test title. */
  via: string;
  /** Server state before the app opens. */
  seed?: (seed: Seed) => void;
  /** Where the journey starts; default Inbox. */
  start?: (seed: Seed) => string;
  /**
   * Performs the action and checks what the user sees. Returns what the command must carry
   * beyond the registry's shape (its target row, values).
   */
  run(t: { app: AppDriver; page: Page; mobile: boolean; seed: Seed }): Promise<Expected>;
}

/** The viewer's local day `offset` days from today, `YYYY-MM-DD`. */
function localDay(page: Page, offset = 0): Promise<string> {
  return page.evaluate((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, offset);
}

/** The outline's row titles in document order. */
function rowTitles(page: Page): Promise<(string | null)[]> {
  return page
    .getByRole('treeitem')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));
}

const JOURNEYS: Record<ActionId, Journey> = {
  'area.create': {
    via: 'Shift+A, or New area in the drawer',
    async run({ app, page, mobile }) {
      if (mobile) await app.press((await app.nav()).getByRole('button', { name: 'New area' }));
      else await page.keyboard.press('Shift+A');
      const dialog = app.dialog('New area');
      await dialog.getByRole('textbox', { name: 'Name' }).fill('Garden');
      if (mobile) await app.press(dialog.getByRole('button', { name: 'Add area' }));
      else await page.keyboard.press('Enter');
      await expect(page.getByRole('textbox', { name: 'Area name' })).toHaveValue('Garden');
      return { values: { name: 'Garden' } };
    },
  },
  'task.create': {
    via: 'Q quick add, or the Quick add thumb button',
    async run({ app, page, mobile }) {
      if (mobile) await app.press(page.getByRole('button', { name: 'Quick add', exact: true }));
      else await page.keyboard.press('q');
      const dialog = app.dialog('Quick add to Inbox');
      await dialog.getByRole('combobox', { name: 'Task' }).fill('Buy stamps');
      if (mobile) await app.press(dialog.getByRole('button', { name: 'Add to Inbox' }));
      else await page.keyboard.press('Enter');
      await expect(app.row('Buy stamps')).toHaveAttribute('data-row-type', 'task');
      return { values: { title: 'Buy stamps', parent_id: null, area_id: null } };
    },
  },
  'person.create': {
    via: 'the palette, or New person in the drawer',
    async run({ app, page, mobile }) {
      if (mobile) await app.press((await app.nav()).getByRole('button', { name: 'New person' }));
      else await app.palette('new person', 'New person…');
      const dialog = app.dialog('New person');
      await dialog.getByRole('textbox', { name: 'Name' }).fill('Grace');
      if (mobile) await app.press(dialog.getByRole('button', { name: 'Add person' }));
      else await page.keyboard.press('Enter');
      await expect(page.getByRole('textbox', { name: 'Person name' })).toHaveValue('Grace');
      return { values: { name: 'Grace' } };
    },
  },
  rename: {
    via: 'F2 then Escape to save, or Rename in the row menu',
    seed: (s) => void s.task('Draft'),
    async run({ app, page, mobile, seed }) {
      if (mobile) {
        await app.rowMenu('Draft', 'Rename');
        const field = app.row('Draft').getByRole('textbox', { name: 'Title' });
        await expect(field).toBeFocused();
        await field.fill('Final draft');
        await app.press(app.title); // leaving the field saves
      } else {
        await app.rowKey('Draft', 'F2');
        await expect(app.row('Draft').getByRole('textbox', { name: 'Title' })).toBeFocused();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('Final draft');
        await page.keyboard.press('Escape');
        await expect(app.row('Final draft')).toBeFocused();
      }
      await expect.poll(() => rowTitles(page)).toEqual(['Final draft']);
      return { id: seed.id('Draft'), values: { title: 'Final draft' } };
    },
  },
  delete: {
    via: 'Delete, or the row menu',
    seed: (s) => void s.task('Old receipts').task('Keep'),
    async run({ app, mobile, seed }) {
      if (mobile) await app.rowMenu('Old receipts', 'Delete');
      else await app.rowKey('Old receipts', 'Delete');
      await expect(app.row('Old receipts')).toHaveCount(0);
      await expect(app.toast).toHaveText('Deleted “Old receipts”');
      if (!mobile) await expect(app.row('Keep')).toBeFocused();
      return { id: seed.id('Old receipts'), table: 'items' };
    },
  },
  restore: {
    via: 'R in Trash, or the row menu there',
    seed: (s) => void s.task('Lost keys').delete('Lost keys'),
    start: () => '#/v/trash',
    async run({ app, mobile, seed }) {
      if (mobile) await app.rowMenu('Lost keys', 'Restore from Trash');
      else await app.rowKey('Lost keys', 'r');
      await expect(app.row('Lost keys')).toHaveCount(0);
      await expect(app.toast).toHaveText('Restored “Lost keys”');
      await app.go('#/v/inbox');
      await expect(app.row('Lost keys')).toBeVisible();
      return { id: seed.id('Lost keys'), table: 'items' };
    },
  },
  'note.edit': {
    via: 'E then Mod+Enter, or the row menu and Save note',
    seed: (s) => void s.task('Trip'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Trip', 'Edit note…');
      else await app.rowKey('Trip', 'e');
      const dialog = app.dialog('Note on “Trip”');
      const note = dialog.getByRole('textbox', { name: 'Note (Markdown)' });
      await expect(note).toBeFocused();
      await note.fill('Pack **boots**');
      if (mobile) await app.press(dialog.getByRole('button', { name: 'Save note' }));
      else await page.keyboard.press('ControlOrMeta+Enter');
      await expect(dialog).toHaveCount(0);
      await expect(app.row('Trip').getByRole('button', { name: 'Note' })).toBeVisible();
      return { id: seed.id('Trip'), values: { body: 'Pack **boots**' } };
    },
  },
  open: {
    via: 'O, or Open in the row menu',
    seed: (s) => void s.task('Plan party'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Plan party', 'Open');
      else await app.rowKey('Plan party', 'o');
      await expect
        .poll(() => page.evaluate(() => location.hash))
        .toBe(`#/i/${seed.id('Plan party')}`);
      await expect(page.getByRole('textbox', { name: 'Task title' })).toHaveValue('Plan party');
      return {};
    },
  },
  reorder: {
    via: 'Alt+Shift+Up, or Move up in the row menu',
    seed: (s) => void s.task('First').task('Second'),
    async run({ app, page, mobile, seed }) {
      expect(await rowTitles(page)).toEqual(['First', 'Second']);
      if (mobile) await app.rowMenu('Second', 'Move up');
      else await app.rowKey('Second', 'Alt+Shift+ArrowUp');
      await expect.poll(() => rowTitles(page)).toEqual(['Second', 'First']);
      if (!mobile) await expect(app.row('Second')).toBeFocused();
      return { id: seed.id('Second'), table: 'items' };
    },
  },
  'color.set': {
    via: 'the palette on an area, or its header menu',
    seed: (s) => void s.area('Home'),
    start: (s) => `#/a/${s.id('Home')}`,
    async run({ app, mobile, seed }) {
      if (mobile) await app.headerMenu('Home', 'Change colour…');
      else await app.palette('colour', 'Change colour…');
      await app.press(app.dialog('Change colour').getByRole('button', { name: 'Blue' }));
      await expect(app.page.getByRole('button', { name: 'Colour: Blue' })).toBeVisible();
      return { id: seed.id('Home'), table: 'areas', values: { color: 'blue' } };
    },
  },
  'icon.set': {
    via: 'the palette on an area, or its header menu',
    seed: (s) => void s.area('Home'),
    start: (s) => `#/a/${s.id('Home')}`,
    async run({ app, mobile, seed }) {
      if (mobile) await app.headerMenu('Home', 'Change icon…');
      else await app.palette('icon', 'Change icon…');
      const dialog = app.dialog('Change icon');
      await dialog.getByRole('searchbox', { name: 'Search icons' }).fill('sparkles');
      await app.press(dialog.getByRole('button', { name: 'Sparkles', exact: true }));
      await expect(dialog).toHaveCount(0);
      // The header shows the area's Lucide icon in place of its colour dot.
      await expect(app.page.locator('.pane-header use[href="/lucide.svg#sparkles"]')).toHaveCount(
        1,
      );
      return { id: seed.id('Home'), table: 'areas', values: { icon: 'sparkles' } };
    },
  },
  'avatar.set': {
    via: 'the photo button on a person, or their header menu; choose an image and save',
    seed: (s) => void s.person('Ada'),
    start: (s) => `#/p/${s.id('Ada')}`,
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.headerMenu('Ada', 'Set photo…');
      else await app.press(page.getByRole('button', { name: 'Add a photo of Ada' }));
      const dialog = app.dialog('Photo');
      await dialog.getByLabel('Choose image').setInputFiles(redBlue());
      await expect(dialog.getByRole('application', { name: 'Photo crop' })).toBeVisible();
      await app.press(dialog.getByRole('button', { name: 'Save photo' }));
      await expect(dialog).toHaveCount(0);
      await expect(app.toast).toHaveText('Set the photo of “Ada”');
      const photo = page.getByRole('button', { name: 'Change the photo of Ada' });
      await expect(photo.locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
      return { id: seed.id('Ada') };
    },
  },
  'avatar.clear': {
    via: 'the palette on a person, or their header menu',
    seed: (s) =>
      void s.person('Ada', {
        avatar: `data:image/png;base64,${png(4, 4, () => RED).toString('base64')}`,
      }),
    start: (s) => `#/p/${s.id('Ada')}`,
    async run({ app, page, mobile, seed }) {
      const photo = page.getByRole('button', { name: 'Change the photo of Ada' });
      await expect(photo.locator('img')).toBeVisible();
      if (mobile) await app.headerMenu('Ada', 'Remove photo');
      else await app.palette('remove photo', 'Remove photo');
      await expect(app.toast).toHaveText('Removed the photo of “Ada”');
      await expect(
        page.getByRole('button', { name: 'Add a photo of Ada' }).locator('.avatar'),
      ).toHaveAttribute('data-initials', 'A');
      return { id: seed.id('Ada'), values: { avatar: null } };
    },
  },
  'date.set': {
    via: 'D then Enter (today), or Set date… and Tomorrow',
    seed: (s) => void s.task('Dentist'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Dentist', 'Set date…');
      else await app.rowKey('Dentist', 'd');
      const dialog = app.dialog('Set date');
      if (mobile) {
        await app.press(dialog.getByRole('button', { name: /^Tomorrow/ }));
      } else {
        await expect(dialog.getByRole('textbox', { name: 'Date' })).toBeFocused();
        await page.keyboard.press('Enter');
      }
      await expect(dialog).toHaveCount(0);
      const day = await localDay(page, mobile ? 1 : 0);
      await expect(app.row('Dentist').getByRole('button', { name: /^Date: / })).toHaveText(
        mobile ? 'Tomorrow' : 'Today',
      );
      return { id: seed.id('Dentist'), values: { date: day } };
    },
  },
  'date.clear': {
    via: 'the Shift+F10 row menu, or the touch row menu',
    seed: (s) => void s.task('Taxes', { date: '2026-12-24' }),
    async run({ app, page, mobile, seed }) {
      const chip = app.row('Taxes').getByRole('button', { name: /^Date: / });
      await expect(chip).toBeVisible();
      if (mobile) {
        await app.rowMenu('Taxes', 'Clear date');
      } else {
        await app.rowKey('Taxes', 'Shift+F10');
        await expect(page.getByRole('menuitem').first()).toBeFocused();
        await page.getByRole('menuitem', { name: 'Clear date', exact: true }).click();
      }
      await expect(chip).toHaveCount(0);
      return { id: seed.id('Taxes') };
    },
  },
  'assignee.set': {
    via: 'P and the person picker, or Assign… in the row menu',
    seed: (s) => void s.person('Ada').task('Review'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Review', 'Assign…');
      else await app.rowKey('Review', 'p');
      const dialog = app.dialog('Assign');
      if (mobile) {
        await app.press(dialog.getByRole('option', { name: 'Ada' }));
      } else {
        await page.keyboard.type('Ada');
        await expect(dialog.getByRole('option', { selected: true })).toHaveText('Ada');
        await page.keyboard.press('Enter');
      }
      await expect(
        app.row('Review').getByRole('button', { name: 'Assigned to Ada' }),
      ).toBeVisible();
      return { id: seed.id('Review'), values: { assignee_id: seed.id('Ada') } };
    },
  },
  'assignee.clear': {
    via: 'the row menu (pointer or touch)',
    seed: (s) => void s.person('Ada').task('Review', { assignee_id: s.id('Ada') }),
    async run({ app, seed }) {
      const chip = app.row('Review').getByRole('button', { name: 'Assigned to Ada' });
      await expect(chip).toBeVisible();
      await app.rowMenu('Review', 'Unassign');
      await expect(chip).toHaveCount(0);
      return { id: seed.id('Review') };
    },
  },
  complete: {
    via: 'Space, or Complete in the row menu; Show done brings the row back',
    seed: (s) => void s.task('Laundry').task('Dishes'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Laundry', 'Complete');
      else await app.rowKey('Laundry', 'Space');
      await expect(app.toast).toHaveText('Completed “Laundry”');
      await expect(app.row('Laundry')).toHaveCount(0);
      if (!mobile) await expect(app.row('Dishes')).toBeFocused();
      await app.press(page.getByRole('button', { name: 'Show done', pressed: false }));
      await expect(app.row('Laundry').getByRole('checkbox')).toBeChecked();
      return { id: seed.id('Laundry') };
    },
  },
  reopen: {
    via: 'X, or Reopen in the row menu, in the Logbook',
    seed: (s) => void s.task('Laundry', { status: 'done' }),
    start: () => '#/v/logbook',
    async run({ app, mobile, seed }) {
      await expect(app.row('Laundry').getByRole('checkbox')).toBeChecked();
      if (mobile) await app.rowMenu('Laundry', 'Reopen');
      else await app.rowKey('Laundry', 'x');
      await expect(app.toast).toHaveText('Reopened “Laundry”');
      await expect(app.row('Laundry')).toHaveCount(0);
      return { id: seed.id('Laundry') };
    },
  },
  'backlog.send': {
    via: 'B, or Send to backlog in the row menu',
    seed: (s) => void s.task('Learn piano'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Learn piano', 'Send to backlog');
      else await app.rowKey('Learn piano', 'b');
      await expect(page.getByRole('heading', { name: /^Backlog/ })).toBeVisible();
      await expect(app.row('Learn piano')).toContainText('Backlog');
      return { id: seed.id('Learn piano') };
    },
  },
  'backlog.restore': {
    via: 'the palette on the row, or the row menu',
    seed: (s) => void s.task('Learn piano', { status: 'backlog' }),
    async run({ app, page, mobile, seed }) {
      await expect(app.row('Learn piano')).toContainText('Backlog');
      if (mobile) {
        await app.rowMenu('Learn piano', 'Restore from backlog');
      } else {
        await app.focusRow('Learn piano');
        await app.palette('restore from backlog', 'Restore from backlog');
      }
      await expect(page.getByRole('heading', { name: /^Open/ })).toBeVisible();
      await expect(app.row('Learn piano')).not.toContainText('Backlog');
      return { id: seed.id('Learn piano') };
    },
  },
  'area.move': {
    via: 'M and the move picker, or Move to area… in the row menu',
    seed: (s) => void s.area('Work').task('Quarterly report'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Quarterly report', 'Move to area…');
      else await app.rowKey('Quarterly report', 'm');
      const dialog = app.dialog('Move to');
      if (mobile) {
        await app.press(dialog.getByRole('option', { name: 'Work' }));
      } else {
        await page.keyboard.type('Work');
        await expect(dialog.getByRole('option', { selected: true })).toHaveText('Work');
        await page.keyboard.press('Enter');
      }
      await expect(app.toast).toHaveText('Moved “Quarterly report” to Work');
      await expect(app.row('Quarterly report')).toHaveCount(0);
      await app.go(`#/a/${seed.id('Work')}`);
      await expect(app.row('Quarterly report')).toBeVisible();
      return { id: seed.id('Quarterly report'), values: { area_id: seed.id('Work') } };
    },
  },
  'area.nest': {
    via: 'M and the nest picker, or Nest in area… in the header menu',
    seed: (s) => void s.area('Home').area('Garden'),
    start: (s) => `#/a/${s.id('Garden')}`,
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.headerMenu('Garden', 'Nest in area…');
      else await page.keyboard.press('m');
      const dialog = app.dialog('Nest in area');
      if (mobile) {
        await app.press(dialog.getByRole('option', { name: 'Home' }));
      } else {
        await page.keyboard.type('Home');
        await expect(dialog.getByRole('option', { selected: true })).toHaveText('Home');
        await page.keyboard.press('Enter');
      }
      await expect(app.toast).toHaveText('Nested “Garden” in Home');
      await expect(
        page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Home' }),
      ).toBeVisible();
      return { id: seed.id('Garden'), values: { parent_id: seed.id('Home') } };
    },
  },
  indent: {
    via: 'Tab, or Indent in the row menu',
    seed: (s) => void s.task('Groceries').task('Milk'),
    async run({ app, mobile, seed }) {
      if (mobile) await app.rowMenu('Milk', 'Indent');
      else await app.rowKey('Milk', 'Tab');
      await expect(app.row('Groceries').getByRole('treeitem', { name: 'Milk' })).toBeVisible();
      await expect(app.row('Milk')).toHaveAttribute('aria-level', '2');
      if (!mobile) await expect(app.row('Milk')).toBeFocused();
      return { id: seed.id('Milk'), values: { parent_id: seed.id('Groceries'), area_id: null } };
    },
  },
  outdent: {
    via: 'Shift+Tab, or Outdent in the row menu',
    seed: (s) => void s.task('Groceries').task('Milk', { parent_id: s.id('Groceries') }),
    async run({ app, mobile, seed }) {
      await expect(app.row('Milk')).toHaveAttribute('aria-level', '2');
      if (mobile) await app.rowMenu('Milk', 'Outdent');
      else await app.rowKey('Milk', 'Shift+Tab');
      await expect(app.row('Milk')).toHaveAttribute('aria-level', '1');
      if (!mobile) await expect(app.row('Milk')).toBeFocused();
      return { id: seed.id('Milk'), values: { parent_id: null } };
    },
  },
  'move.under': {
    via: 'the palette and the move picker, or Move under… in the row menu',
    seed: (s) => void s.task('Errands').task('Stamps'),
    async run({ app, page, mobile, seed }) {
      if (mobile) {
        await app.rowMenu('Stamps', 'Move under…');
      } else {
        await app.focusRow('Stamps');
        await app.palette('move under', 'Move under…');
      }
      const dialog = app.dialog('Move to');
      if (mobile) {
        await app.press(dialog.getByRole('option', { name: 'Errands' }));
      } else {
        await page.keyboard.type('Errands');
        await expect(dialog.getByRole('option', { selected: true })).toContainText('Errands');
        await page.keyboard.press('Enter');
      }
      await expect(app.row('Errands').getByRole('treeitem', { name: 'Stamps' })).toBeVisible();
      return { id: seed.id('Stamps'), values: { parent_id: seed.id('Errands') } };
    },
  },
  'child.add': {
    via: 'A, type, Escape; or Add child task in the row menu',
    seed: (s) => void s.task('Garden'),
    async run({ app, page, mobile, seed }) {
      if (mobile) await app.rowMenu('Garden', 'Add child task');
      else await app.rowKey('Garden', 'a');
      const child = app.row('Garden').getByRole('treeitem', { name: 'Untitled' });
      const field = child.getByRole('textbox', { name: 'Title' });
      await expect(field).toBeFocused();
      if (mobile) {
        await field.fill('Weed beds');
        await app.press(app.title);
      } else {
        await page.keyboard.type('Weed beds');
        await page.keyboard.press('Escape');
      }
      const added = app.row('Garden').getByRole('treeitem', { name: 'Weed beds' });
      await expect(added).toHaveAttribute('aria-level', '2');
      if (!mobile) await expect(added).toBeFocused();
      return { values: { parent_id: seed.id('Garden'), area_id: null } };
    },
  },
};

test('every registry action has a journey', () => {
  expect(Object.keys(JOURNEYS).sort()).toEqual(REGISTRY.map((action) => action.id).sort());
});

for (const [id, journey] of Object.entries(JOURNEYS)) {
  test(`${id}: ${journey.via}`, async ({ app, page, server, isMobile }) => {
    const seed = new Seed();
    journey.seed?.(seed);
    await server.seed(seed.commands);
    await app.open(journey.start?.(seed));
    const expected = await journey.run({ app, page, mobile: isMobile, seed });
    await expectCommand(server, id, expected);
  });
}
