import { expect, test } from './fixtures.ts';
import { appCommands } from './registry.ts';
import { Seed } from './seed.ts';

// Saved views are synced rows edited outside the action registry (contract §9, §10): create one
// from the navigation, edit its filter, delete it, and bring it back with undo.
test('a view is created, edited, deleted, and restored by undo', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  await server.seed(new Seed().task('Buy milk').task('Old receipt', { status: 'done' }).commands);
  await app.open();

  await app.press((await app.nav()).getByRole('button', { name: 'New view' }));
  const create = app.dialog('New view');
  await create.getByRole('textbox', { name: 'Name' }).fill('Errands');
  await expect(create.getByRole('checkbox', { name: 'Open' })).toBeChecked();
  await create.getByRole('combobox', { name: 'Group by' }).selectOption('none');
  await app.press(create.getByRole('button', { name: 'Create view' }));
  await expect(app.title).toHaveText('Errands');
  await expect(app.row('Buy milk')).toBeVisible();
  await expect(app.row('Old receipt')).toHaveCount(0);
  const viewId = /^#\/v\/(.+)$/.exec(await page.evaluate(() => location.hash))?.[1];
  expect(viewId).toBeDefined();
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'put',
      table: 'views',
      id: viewId,
      values: expect.objectContaining({
        name: 'Errands',
        scope: { type: 'all' },
        filter: { status: ['open'] },
        group_by: 'none',
      }),
    });

  await app.press(page.getByRole('button', { name: 'Edit view' }));
  const edit = app.dialog('Edit view');
  await edit.getByRole('textbox', { name: 'Name' }).fill('Errands and done');
  await app.press(edit.getByRole('checkbox', { name: 'Done' }));
  await app.press(edit.getByRole('button', { name: 'Save view' }));
  await expect(app.title).toHaveText('Errands and done');
  await expect(app.row('Old receipt')).toBeVisible();
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({
      op: 'patch',
      table: 'views',
      id: viewId,
      values: expect.objectContaining({
        name: 'Errands and done',
        filter: { status: ['open', 'done'] },
      }),
    });

  await app.press(page.getByRole('button', { name: 'Edit view' }));
  await app.press(app.dialog('Edit view').getByRole('button', { name: 'Delete view' }));
  await expect(app.toast).toHaveText('Deleted view “Errands and done”');
  await expect(app.title).toHaveText('Inbox');
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({ op: 'delete', table: 'views', id: viewId });
  const nav = await app.nav();
  await expect(nav.getByRole('link', { name: 'Errands and done' })).toHaveCount(0);
  if (isMobile) await page.keyboard.press('Escape');

  if (isMobile) await app.press(page.getByRole('button', { name: 'Undo' }));
  else await page.keyboard.press('ControlOrMeta+z');
  await expect(app.toast).toHaveText('Undid: Deleted view “Errands and done”');
  await expect
    .poll(() => appCommands(server))
    .toContainEqual({ op: 'restore', table: 'views', id: viewId });
  await app.press((await app.nav()).getByRole('link', { name: 'Errands and done' }));
  await expect(app.title).toHaveText('Errands and done');
  await expect(app.row('Old receipt')).toBeVisible();
});
