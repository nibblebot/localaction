// The app-shell service worker. `vite-plugin-pwa.ts` compiles this file to `/sw.js` after each
// build and prepends `VERSION` (a hash of the build's files) and `PRECACHE` (every built file but
// the worker itself). It is a classic script with no imports: `moduleDetection: force` (tsconfig)
// keeps the declarations below local to this file.
//
// - Install precaches the shell into `localaction-<VERSION>`, then takes over at once
//   (`skipWaiting`, `clients.claim`), so a new build replaces the old one without waiting for every
//   tab to close; the sync engine reloads the page when the server's schema moves ahead.
// - Navigations go to the network first and fall back to the cached `index.html`, so the app loads
//   with no network and never pins an old shell while the server is reachable.
// - Other same-origin GETs are answered from the precache, else the network, and never cached at
//   runtime. `/api/` is never touched: sync owns offline behaviour for data.
// - Activate deletes every other `localaction-*` cache, including the previous app's.

declare const VERSION: string;
declare const PRECACHE: readonly string[];

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}

interface ServiceWorkerScope {
  readonly location: Location;
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
}

declare const self: ServiceWorkerScope;

const PREFIX = 'localaction-';
const CACHE = PREFIX + VERSION;
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // Bypass the HTTP cache so the precache holds exactly this build's bytes.
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async (error: unknown) => {
        const shell = await caches.match(SHELL, { cacheName: CACHE });
        if (shell) return shell;
        throw error;
      }),
    );
    return;
  }
  event.respondWith(
    caches.match(request, { cacheName: CACHE }).then((hit) => hit ?? fetch(request)),
  );
});
