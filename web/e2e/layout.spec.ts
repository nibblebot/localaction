import { expect, test } from './fixtures.ts';
import { Seed } from './seed.ts';

const LONG = 'Kitchen remodel: compare the three contractor quotes and book the earliest start';

// A phone-sized viewport (the size the clipping was reported at) on both projects.
test.use({ viewport: { width: 390, height: 844 } });

test('a long row title ends in an ellipsis and shows in full while editing', async ({
  app,
  page,
  server,
}) => {
  const seed = new Seed().person('Ada');
  seed.task(LONG, { date: '2026-12-24', assignee_id: seed.id('Ada') });
  await server.seed(seed.commands);
  await app.open();

  const field = app.row(LONG).getByRole('textbox', { name: 'Title' });
  const metrics = () =>
    field.evaluate((input: HTMLInputElement) => ({
      overflow: getComputedStyle(input).textOverflow,
      clipped: input.scrollWidth > input.clientWidth,
    }));
  expect(await metrics()).toEqual({ overflow: 'ellipsis', clipped: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await field.focus();
  expect(await metrics()).toEqual({ overflow: 'clip', clipped: true });
  await expect(field).toHaveValue(LONG);
});
