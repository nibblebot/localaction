import type { Locator, Page } from '@playwright/test';
import type { AppDriver } from './app.ts';
import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

// Areas nest two levels deep (contract §2): a sub-area sits under its parent in the navigation,
// is made in the New area dialog's Inside field, and moves between levels with "Nest in area…"
// (M on desktop, the header menu on the Android device). Every step is undoable.

/** The "Areas in <parent>" list of the navigation: the sub-areas shown nested under a parent. */
function subList(nav: Locator, parent: string): Locator {
  return nav.getByRole('list', { name: `Areas in ${parent}`, exact: true });
}

/** Runs `check` against the navigation, opening the drawer on the device and closing it after. */
async function inNav(app: AppDriver, page: Page, check: (nav: Locator) => Promise<void>) {
  const nav = await app.nav();
  await check(nav);
  if (app.mobile) await page.keyboard.press('Escape');
}

/** Creates an area through the New area dialog; `inside` names the parent in the Inside field. */
async function createArea(app: AppDriver, page: Page, name: string, inside?: string) {
  if (app.mobile) {
    await app.press((await app.nav()).getByRole('button', { name: 'New area' }));
  } else {
    await page.keyboard.press('Shift+A');
  }
  const dialog = app.dialog('New area');
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  if (inside !== undefined) {
    await dialog.getByRole('combobox', { name: 'Inside' }).selectOption({ label: inside });
  }
  await app.press(dialog.getByRole('button', { name: 'Add area' }));
  await expect(page.getByRole('textbox', { name: 'Area name' })).toHaveValue(name);
}

/** Opens the Nest in area picker for the focused area and picks `destination`. */
async function nest(app: AppDriver, page: Page, area: string, destination: string) {
  if (app.mobile) {
    await app.headerMenu(area, 'Nest in area…');
  } else {
    await page.locator('#main').focus();
    await page.keyboard.press('m');
  }
  const dialog = app.dialog('Nest in area');
  await app.press(dialog.getByRole('option', { name: destination, exact: true }));
  await expect(dialog).toHaveCount(0);
}

/** Undoes the latest action: Mod+Z on desktop, the palette on the device. */
async function undo(app: AppDriver, page: Page) {
  if (app.mobile) await app.palette('undo', 'Undo');
  else await page.keyboard.press('ControlOrMeta+z');
}

test('a sub-area nests in the navigation and moves between levels with undo', async ({
  app,
  page,
  server,
}, testInfo) => {
  await app.open();
  const parentCrumb = page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Home', exact: true });

  // A top-level area, then a sub-area made inside it.
  await createArea(app, page, 'Home');
  await expect(app.toast).toHaveText('Added area “Home”');
  await expect(parentCrumb).toHaveCount(0);
  await createArea(app, page, 'Kitchen', 'Home');
  await expect(parentCrumb).toBeVisible();
  await inNav(app, page, async (nav) => {
    await expect(subList(nav, 'Home').getByRole('link', { name: 'Kitchen' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Home' })).toBeVisible();
    await testInfo.attach('navigation.png', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  // A task added in the sub-area shows there and in its parent (an area view covers its
  // sub-areas).
  const add = page.getByRole('combobox', { name: 'New task', exact: true });
  await app.press(add);
  await add.fill('Wipe counters');
  await add.press('Enter');
  await expect(app.row('Wipe counters')).toBeVisible();
  await app.title.click();
  await parentCrumb.click();
  await expect(page.getByRole('textbox', { name: 'Area name' })).toHaveValue('Home');
  await expect(app.row('Wipe counters')).toBeVisible();
  await inNav(app, page, (nav) => nav.getByRole('link', { name: 'Kitchen' }).click());
  await expect(page.getByRole('textbox', { name: 'Area name' })).toHaveValue('Kitchen');

  // To the top level and back with the picker.
  await nest(app, page, 'Kitchen', 'Top level');
  await expect(app.toast).toHaveText('Moved “Home › Kitchen” to the top level');
  await expect(parentCrumb).toHaveCount(0);
  await inNav(app, page, async (nav) => {
    await expect(subList(nav, 'Home')).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Kitchen' })).toBeVisible();
  });
  await expect(app.row('Wipe counters')).toBeVisible();
  await nest(app, page, 'Kitchen', 'Home');
  await expect(app.toast).toHaveText('Nested “Kitchen” in Home');
  await expect(parentCrumb).toBeVisible();
  await inNav(app, page, async (nav) => {
    await expect(subList(nav, 'Home').getByRole('link', { name: 'Kitchen' })).toBeVisible();
  });

  // Undo walks it back: out of Home, then back into it.
  await undo(app, page);
  await expect(app.toast).toHaveText('Undid: Nested “Kitchen” in Home');
  await expect(parentCrumb).toHaveCount(0);
  await inNav(app, page, async (nav) => {
    await expect(subList(nav, 'Home')).toHaveCount(0);
  });
  await undo(app, page);
  await expect(app.toast).toHaveText('Undid: Moved “Home › Kitchen” to the top level');
  await expect(parentCrumb).toBeVisible();
  await inNav(app, page, async (nav) => {
    await expect(subList(nav, 'Home').getByRole('link', { name: 'Kitchen' })).toBeVisible();
  });

  // The server agrees: Kitchen is a sub-area of Home again, its task kept.
  const { areas, items } = (await server.snapshot()).tables;
  const home = areas.find((area) => area.name === 'Home');
  const kitchen = areas.find((area) => area.name === 'Kitchen');
  expect(home?.parent_id).toBeNull();
  expect(kitchen?.parent_id).toBe(home?.id);
  expect(items.find((item) => item.title === 'Wipe counters')?.area_id).toBe(kitchen?.id);
  const moves = (await appCommands(server)).filter(
    (command) => command.op === 'move' && command.table === 'areas',
  );
  expect(moves.length).toBeGreaterThanOrEqual(4);
});

test('an area with sub-areas cannot nest, and a sub-area offers the top level', async ({
  app,
  page,
  server,
}) => {
  const seed = new Seed().area('Home').area('Work');
  seed.area('Garden', { parent_id: seed.id('Home') });
  await server.seed(seed.commands);
  await app.open(`#/a/${seed.id('Home')}`);

  // Home holds a sub-area, so nesting it would make three levels: no Nest action, with the reason.
  if (app.mobile) {
    await app.press(
      page.locator('.pane-header').getByRole('button', { name: 'Actions for “Home”', exact: true }),
    );
    await expect(page.getByRole('menuitem', { name: 'Nest in area…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
  } else {
    await page.locator('#main').focus();
    await page.keyboard.press('m');
    await expect(app.toast).toHaveText("Can't nest the area: areas nest two levels deep at most");
  }

  // Garden is a sub-area: the picker lists the top level and Work, not Home (its parent).
  await app.go(`#/a/${seed.id('Garden')}`);
  if (app.mobile) {
    await app.headerMenu('Garden', 'Nest in area…');
  } else {
    await page.locator('#main').focus();
    await page.keyboard.press('m');
  }
  const dialog = app.dialog('Nest in area');
  await expect(dialog.getByRole('option')).toHaveText(['Top level', 'Work']);
});
