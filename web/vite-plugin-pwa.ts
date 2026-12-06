// Makes the build an installable PWA:
//
// - Every page links the manifest (`public/manifest.webmanifest`), its theme colour, and the icons.
// - After a build, `src/pwa/sw.ts` is compiled to `dist/sw.js` with the precache list (every built
//   file but the worker and source maps) and a cache version hashed from those files' contents and
//   the worker itself, so any change to the build rolls the cache.
// - The dev server answers `/sw.js` with a worker that deletes the app's caches and unregisters
//   itself: browsers re-check a registered worker's script on navigation, so a worker a production
//   build left on the same origin replaces itself with this one instead of serving a stale shell.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { transformWithOxc, type Plugin } from 'vite';

const WORKER_SOURCE = resolve(import.meta.dirname, 'src/pwa/sw.ts');
const WORKER_FILE = 'sw.js';

/** Light canvas (`--bg`, DESIGN.md); the manifest's `theme_color` matches. */
const THEME_COLOR = '#f5f3fa';

const DEV_WORKER = `self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('localaction-')).map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) => Promise.all(clients.map((client) => client.navigate(client.url)))),
  );
});
`;

export default function pwa(): Plugin {
  return {
    name: 'localaction-pwa',
    transformIndexHtml: () =>
      [
        { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: THEME_COLOR } },
        { tag: 'link', attrs: { rel: 'icon', href: '/icons/icon.svg', type: 'image/svg+xml' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/icons/maskable-192.png' } },
      ].map((tag) => ({ ...tag, injectTo: 'head' as const })),
    configureServer(server) {
      server.middlewares.use(`/${WORKER_FILE}`, (_req, res) => {
        res.setHeader('content-type', 'text/javascript; charset=utf-8');
        res.setHeader('cache-control', 'no-cache');
        res.end(DEV_WORKER);
      });
    },
    async writeBundle({ dir }) {
      if (!dir) throw new Error('localaction-pwa: the build has no output directory');
      const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((rel) => statSync(join(dir, rel)).isFile())
        .map((rel) => rel.split(sep).join('/'))
        .filter((rel) => rel !== WORKER_FILE && !rel.endsWith('.map'))
        .sort();
      if (!files.includes('index.html')) {
        throw new Error(`localaction-pwa: ${dir} has no index.html to precache`);
      }
      const { code } = await transformWithOxc(readFileSync(WORKER_SOURCE, 'utf8'), WORKER_SOURCE);
      const hash = createHash('sha256').update(code);
      for (const rel of files) {
        const content = readFileSync(join(dir, rel));
        hash.update(`\0${rel}\0${content.length}\0`).update(content);
      }
      const version = hash.digest('hex').slice(0, 16);
      const precache = JSON.stringify(files.map((rel) => `/${rel}`));
      writeFileSync(
        join(dir, WORKER_FILE),
        `const VERSION = '${version}';\nconst PRECACHE = ${precache};\n${code}`,
      );
    },
  };
}
