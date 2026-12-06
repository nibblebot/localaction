// Service worker registration, imported once for its effect by `main.tsx`.
//
// Production builds register `/sw.js` (compiled from `sw.ts` by `vite-plugin-pwa.ts`) once the page
// has loaded, so precaching never competes with the first render. Development registers nothing
// and removes any worker and cache a production build served on the same origin left behind, so
// nothing shadows the dev server; the dev server also answers `/sw.js` with a worker that removes
// itself, for a worker that keeps serving an old shell and so never runs this code.

function register(): void {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((error: unknown) => {
    console.warn('service worker registration failed:', error);
  });
}

if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  } else {
    void navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((r) => r.unregister())));
    void caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith('localaction-')).map((k) => caches.delete(k))),
      );
  }
}
