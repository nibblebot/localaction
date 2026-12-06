import { expect, openApp, test } from './fixtures.ts';

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

test('the app is installable and its manifest and icons resolve', async ({
  page,
  request,
  server,
}) => {
  await openApp(page, server);
  const cdp = await page.context().newCDPSession(page);
  expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  const manifest = await cdp.send('Page.getAppManifest');
  expect(manifest.errors).toEqual([]);
  expect(new URL(manifest.url).pathname).toBe('/manifest.webmanifest');

  // One theme colour per colour scheme, from index.html; nothing else adds one.
  const themes = await page
    .locator('meta[name="theme-color"]')
    .evaluateAll((metas) => metas.map((m) => [m.getAttribute('media'), m.getAttribute('content')]));
  expect(themes).toEqual([
    ['(prefers-color-scheme: light)', '#f5f3fa'],
    ['(prefers-color-scheme: dark)', '#0f1115'],
  ]);

  const res = await request.get('/manifest.webmanifest');
  expect(res.headers()['content-type']).toBe('application/manifest+json');
  const body = (await res.json()) as Record<string, unknown> & { icons: ManifestIcon[] };
  expect(body).toMatchObject({
    name: 'LocalAction',
    short_name: 'LocalAction',
    start_url: '/',
    scope: '/',
    display: 'standalone',
  });
  expect(body.icons.map((icon) => `${icon.sizes} ${icon.type} ${icon.purpose}`).sort()).toEqual([
    '192x192 image/png any',
    '192x192 image/png maskable',
    '512x512 image/png any',
    '512x512 image/png maskable',
    'any image/svg+xml any',
  ]);
  for (const icon of body.icons) {
    const file = await request.get(icon.src);
    expect(file.status(), icon.src).toBe(200);
    expect(file.headers()['content-type'], icon.src).toBe(icon.type);
    if (icon.type !== 'image/png') continue;
    // The PNG header's IHDR chunk holds width and height as big-endian 32-bit integers.
    const png = await file.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
  }
});
