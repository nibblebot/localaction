// People's photos: the crop dialog by keyboard (desktop) and by touch (Pixel 7), the avatar in
// every place a person appears, replace and remove with undo, sync to another browser, and a photo
// set while offline.
import type { Browser, Locator, Page } from '@playwright/test';
import { DEFAULT_PROGRESS, GUIDE_STORAGE_KEY, serializeProgress } from '../src/ui/guide.ts';
import { AppDriver } from './app.ts';
import { expect, test } from './fixtures.ts';
import { png, redBlue, BLUE } from './images.ts';
import type { E2EServer } from './server.ts';
import { Seed } from './seed.ts';

/** Which colour the saved photo shows at its corners and centre: `red` or `blue` per sample. */
function photoColours(img: Locator): Promise<string[]> {
  return img.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    const canvas = document.createElement('canvas');
    canvas.width = el.naturalWidth;
    canvas.height = el.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(el, 0, 0);
    const [w, h] = [el.naturalWidth - 1, el.naturalHeight - 1];
    const points = [
      [4, 4],
      [w - 4, 4],
      [w >> 1, h >> 1],
      [4, h - 4],
      [w - 4, h - 4],
    ];
    return points.map(([x, y]) => {
      const [r, , b] = ctx.getImageData(x!, y!, 1, 1).data;
      return b! > r! ? 'blue' : 'red';
    });
  });
}

/**
 * Real touch input through the DevTools protocol: each step is a list of finger positions. Events
 * go one animation frame apart, as a finger's do: a gesture dispatched in one burst ends so close
 * to the next tap that Chrome's gesture recognizer swallows that tap's click.
 */
async function touch(page: Page, steps: { x: number; y: number }[][]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const frame = () =>
    page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<number>();
      requestAnimationFrame(resolve);
      return promise;
    });
  const [first, ...rest] = steps;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: first! });
  for (const points of rest) {
    await frame();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points });
  }
  await frame();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await frame();
  await cdp.detach();
}

/** Opens a second, independent browser on the server: another client of the same data. */
async function otherClient(browser: Browser, server: E2EServer, mobile: boolean) {
  const context = await browser.newContext({ baseURL: server.url });
  await context.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: GUIDE_STORAGE_KEY,
    value: serializeProgress({ ...DEFAULT_PROGRESS, welcomed: true, tips: false }),
  });
  const app = new AppDriver(await context.newPage(), server, mobile);
  return { app, close: () => context.close() };
}

test('the chosen square is the photo, shown wherever the person appears', async ({
  app,
  page,
  server,
}) => {
  const seed = new Seed().person('Ada');
  seed.task('Review', { assignee_id: seed.id('Ada') });
  await server.seed(seed.commands);
  await app.open(`#/p/${seed.id('Ada')}`);
  await expect(
    page.getByRole('button', { name: 'Add a photo of Ada' }).locator('.avatar'),
  ).toHaveAttribute('data-initials', 'A');

  await app.press(page.getByRole('button', { name: 'Add a photo of Ada' }));
  const dialog = app.dialog('Photo');
  await dialog.getByLabel('Choose image').setInputFiles(redBlue());
  const area = dialog.getByRole('application', { name: 'Photo crop' });
  const zoom = dialog.getByRole('slider', { name: 'Zoom' });
  await expect(zoom).toHaveValue('1');

  // The square starts centred, over both halves; move it onto the blue half and zoom in.
  if (app.mobile) {
    const box = (await area.boundingBox())!;
    const y = box.y + box.height / 2;
    const x0 = box.x + box.width / 2;
    await touch(
      page,
      [0, 0.25, 0.5, 0.75, 1].map((f) => [{ x: x0 + f * box.width * 0.6, y }]),
    );
    // Spread two fingers apart: zoom in.
    await touch(
      page,
      [0, 0.5, 1].map((f) => [
        { x: x0 - 20 - f * 30, y },
        { x: x0 + 20 + f * 30, y },
      ]),
    );
  } else {
    await area.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('+');
    await page.keyboard.press('+');
  }
  await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(1);
  await app.press(dialog.getByRole('button', { name: 'Save photo' }));
  await expect(dialog).toHaveCount(0);

  const header = page.getByRole('button', { name: 'Change the photo of Ada' });
  await expect(header.locator('img')).toBeVisible();
  expect(await photoColours(header.locator('img'))).toEqual(Array(5).fill('blue'));
  const src = await header.locator('img').getAttribute('src');

  // Navigation, the outline row's assignee chip, the task header, and the assign picker.
  const nav = await app.nav();
  await expect(nav.getByRole('link', { name: /^Ada/ }).locator('img')).toHaveAttribute('src', src!);
  if (app.mobile) await page.keyboard.press('Escape');
  await app.go('#/v/inbox');
  const chip = app.row('Review').getByRole('button', { name: 'Assigned to Ada' });
  await expect(chip.locator('img')).toHaveAttribute('src', src!);
  await app.go(`#/i/${seed.id('Review')}`);
  const assign = page.getByRole('button', { name: 'Assigned to Ada. Change' });
  await expect(assign.locator('img')).toHaveAttribute('src', src!);
  await app.press(assign);
  await expect(
    app.dialog('Assign').getByRole('option', { name: /Ada/ }).locator('img'),
  ).toHaveAttribute('src', src!);
});

test('replacing and removing a photo sync to another client and undo', async ({
  app,
  page,
  server,
  browser,
}) => {
  const original = `data:image/png;base64,${png(8, 8, () => BLUE).toString('base64')}`;
  const seed = new Seed().person('Ada', { avatar: original });
  await server.seed(seed.commands);
  const person = `#/p/${seed.id('Ada')}`;
  await app.open(person);
  const other = await otherClient(browser, server, app.mobile);
  try {
    await other.app.open(person);
    const theirs = other.app.page.locator('.pane-header .avatar');
    await expect(theirs.locator('img')).toHaveAttribute('src', original);

    // Replace.
    await app.press(page.getByRole('button', { name: 'Change the photo of Ada' }));
    const dialog = app.dialog('Photo');
    await expect(dialog.getByRole('button', { name: 'Remove photo' })).toBeVisible();
    await dialog.getByLabel('Choose image').setInputFiles(redBlue());
    await app.press(dialog.getByRole('button', { name: 'Save photo' }));
    await expect(app.toast).toHaveText('Set the photo of “Ada”');
    const replaced = await page.locator('.pane-header .avatar img').getAttribute('src');
    expect(replaced).not.toBe(original);
    await expect(theirs.locator('img')).toHaveAttribute('src', replaced!);

    // Undo puts the original back, here and there.
    if (app.mobile) await app.press(page.getByRole('button', { name: 'Undo', exact: true }));
    else await page.keyboard.press('ControlOrMeta+z');
    await expect(app.toast).toHaveText('Undid: Set the photo of “Ada”');
    await expect(theirs.locator('img')).toHaveAttribute('src', original);

    // Remove from the dialog: initials take its place.
    await app.press(page.getByRole('button', { name: 'Change the photo of Ada' }));
    await app.press(app.dialog('Photo').getByRole('button', { name: 'Remove photo' }));
    await expect(app.toast).toHaveText('Removed the photo of “Ada”');
    await expect(page.getByRole('button', { name: 'Add a photo of Ada' })).toBeVisible();
    await expect(theirs).toHaveAttribute('data-initials', 'A');

    if (app.mobile) await app.press(page.getByRole('button', { name: 'Undo', exact: true }));
    else await page.keyboard.press('ControlOrMeta+z');
    await expect(theirs.locator('img')).toHaveAttribute('src', original);
    expect((await server.snapshot()).tables.people[0]!.avatar).toBe(original);
  } finally {
    await other.close();
  }
});

test('a photo set offline shows at once and syncs after reconnecting', async ({
  app,
  page,
  context,
  server,
}) => {
  const seed = new Seed().person('Ada');
  await server.seed(seed.commands);
  await app.open(`#/p/${seed.id('Ada')}`);

  await context.setOffline(true);
  await expect(app.badge).toHaveText('Offline');
  await app.press(page.getByRole('button', { name: 'Add a photo of Ada' }));
  const dialog = app.dialog('Photo');
  await dialog.getByLabel('Choose image').setInputFiles(redBlue());
  await app.press(dialog.getByRole('button', { name: 'Save photo' }));
  const photo = page.locator('.pane-header .avatar img');
  await expect(photo).toBeVisible();
  await expect(app.badge).toHaveText('Offline · 1 pending');
  expect((await server.snapshot()).tables.people[0]!.avatar).toBeNull();

  await context.setOffline(false);
  await expect(app.badge).toHaveText('Synced');
  expect((await server.snapshot()).tables.people[0]!.avatar).toBe(await photo.getAttribute('src'));
});

test('the crop dialog says when a file is not an image', async ({ app, page, server }) => {
  const seed = new Seed().person('Ada');
  await server.seed(seed.commands);
  await app.open(`#/p/${seed.id('Ada')}`);
  await app.press(page.getByRole('button', { name: 'Add a photo of Ada' }));
  const dialog = app.dialog('Photo');
  await dialog
    .getByLabel('Choose image')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(dialog.getByRole('alert')).toHaveText(
    'That file is not an image this browser can open.',
  );
  await expect(dialog.getByRole('button', { name: 'Save photo' })).toHaveCount(0);
});
