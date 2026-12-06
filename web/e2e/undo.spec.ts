import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

// Undo (contract §11) sends the inverse of the latest action as new commands, newest first: Mod+Z
// or the palette on desktop, the toast's Undo button or the palette on the device.
test('undo reverses the latest actions in order', async ({ app, page, server, isMobile }) => {
  const seed = new Seed().task('Alpha').task('Beta');
  await server.seed(seed.commands);
  await app.open();

  if (isMobile) {
    await app.rowMenu('Alpha', 'Complete');
    await app.rowMenu('Beta', 'Delete');
  } else {
    await app.rowKey('Alpha', 'Space');
    await app.rowKey('Beta', 'Delete');
  }
  await expect(app.row('Alpha').getByRole('checkbox')).toBeChecked();
  await expect(app.row('Beta')).toHaveCount(0);
  await expect(app.toast).toHaveText('Deleted “Beta”');

  if (isMobile) await app.press(page.getByRole('button', { name: 'Undo', exact: true }));
  else await page.keyboard.press('ControlOrMeta+z');
  await expect(app.toast).toHaveText('Undid: Deleted “Beta”');
  await expect(app.row('Beta')).toBeVisible();
  await expect(app.row('Alpha').getByRole('checkbox')).toBeChecked();

  if (isMobile) await app.palette('undo', 'Undo');
  else await page.keyboard.press('ControlOrMeta+z');
  await expect(app.toast).toHaveText('Undid: Completed “Alpha”');
  await expect(app.row('Alpha').getByRole('checkbox')).not.toBeChecked();

  if (!isMobile) {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(app.toast).toHaveText('Nothing to undo');
  }

  const [alpha, beta] = [seed.id('Alpha'), seed.id('Beta')];
  await expect
    .poll(() => appCommands(server))
    .toEqual([
      { op: 'patch', table: 'items', id: alpha, values: { status: 'done' } },
      { op: 'delete', table: 'items', id: beta },
      { op: 'restore', table: 'items', id: beta },
      { op: 'patch', table: 'items', id: alpha, values: { status: 'open' } },
    ]);
  const items = (await server.snapshot()).tables.items;
  expect(items.map((item) => [item.title, item.status, item.deleted_at])).toEqual(
    expect.arrayContaining([
      ['Alpha', 'open', null],
      ['Beta', 'open', null],
    ]),
  );
});
