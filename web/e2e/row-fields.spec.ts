import { expect, test } from './fixtures.ts';
import { expectCommand } from './registry.ts';
import { Seed } from './seed.ts';

// Task rows carry the Area, Person, and Date controls in every view: a set value is a chip, an
// unset one a quiet icon, and each opens its picker in place through the one write path.
test('a task row sets area, assignee, and date in place in custom, area, and person views', async ({
  app,
  page,
  server,
  isMobile,
}) => {
  const seed = new Seed();
  seed.area('Home');
  seed.area('Work');
  seed.person('Ada');
  seed.task('Plan trip');
  seed.task('Report', { area_id: seed.id('Work') });
  seed.task('Review', { assignee_id: seed.id('Ada') });
  seed.commands.push({
    op: 'put',
    table: 'views',
    id: 'everything',
    values: {
      name: 'Everything',
      scope: { type: 'all' },
      filter: { status: ['open'] },
      group_by: 'none',
      sort: 'position',
    },
  });
  await server.seed(seed.commands);
  await app.open('#/v/everything');

  const row = app.row('Plan trip');
  for (const name of ['Set area', 'Assign', 'Set date']) {
    await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
  }
  if (isMobile) {
    for (const name of ['Set area', 'Assign', 'Set date']) {
      const box = await row.getByRole('button', { name, exact: true }).boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(32);
      expect(box?.height).toBeGreaterThanOrEqual(32);
    }
  }

  await app.press(row.getByRole('button', { name: 'Set area', exact: true }));
  await app.press(app.dialog('Move to').getByRole('option', { name: 'Work', exact: true }));
  await expect(app.toast).toHaveText('Moved “Plan trip” to Work');
  await expect(row.getByRole('button', { name: 'Area: Work', exact: true })).toBeVisible();
  await expectCommand(server, 'area.move', {
    id: seed.id('Plan trip'),
    values: { area_id: seed.id('Work') },
  });

  await app.press(row.getByRole('button', { name: 'Assign', exact: true }));
  await app.press(app.dialog('Assign').getByRole('option', { name: 'Ada', exact: true }));
  await expect(app.toast).toHaveText('Assigned “Plan trip” to Ada');
  await expect(row.getByRole('button', { name: 'Assigned to Ada', exact: true })).toBeVisible();
  await expectCommand(server, 'assignee.set', {
    id: seed.id('Plan trip'),
    values: { assignee_id: seed.id('Ada') },
  });

  await app.press(row.getByRole('button', { name: 'Set date', exact: true }));
  await app.press(app.dialog('Set date').getByRole('button', { name: /^Today/ }));
  await expect(row.getByRole('button', { name: /^Date: / })).toBeVisible();
  await expectCommand(server, 'date.set', { id: seed.id('Plan trip') });

  if (isMobile) await app.press(page.getByRole('button', { name: 'Undo' }));
  else await page.keyboard.press('ControlOrMeta+z');
  await expect(row.getByRole('button', { name: 'Set date', exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Area: Work', exact: true })).toBeVisible();

  await app.go(`#/a/${seed.id('Work')}`);
  const inArea = app.row('Report');
  await expect(inArea.getByRole('button', { name: 'Area: Work', exact: true })).toBeVisible();
  await expect(inArea.getByRole('button', { name: 'Assign', exact: true })).toBeVisible();
  await expect(inArea.getByRole('button', { name: 'Set date', exact: true })).toBeVisible();

  await app.go(`#/p/${seed.id('Ada')}`);
  const inPerson = app.row('Review');
  await expect(inPerson.getByRole('button', { name: 'Set area', exact: true })).toBeVisible();
  await expect(
    inPerson.getByRole('button', { name: 'Assigned to Ada', exact: true }),
  ).toBeVisible();
  await expect(inPerson.getByRole('button', { name: 'Set date', exact: true })).toBeVisible();
});
