// The installed Pages shortcut now opens the first-party AFE application.
const scope = new URL(self.registration.scope);
const offlineCache = 'afe-charge-pages-v77:' + scope.pathname;
const landing = new URL('index.html', scope).href;
const routes = new Set(['', 'index.html', 'field', 'field/', 'field/index.html'].map(path => new URL(path, scope).pathname));
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(offlineCache);
    await cache.add(new Request(landing, {cache:'reload', credentials:'omit'}));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (!key.startsWith('afe-charge-production-') && !key.startsWith('afe-charge-test-')) continue;
      const cache = await caches.open(key);
      const own = (await cache.keys()).filter(request => {
        const url = new URL(request.url);
        return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
      });
      if (!own.length) continue;
      await Promise.all(own.map(request => cache.delete(request)));
      if (!(await cache.keys()).length) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.mode !== 'navigate' || url.origin !== scope.origin || !routes.has(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () => (await (await caches.open(offlineCache)).match(landing)) || Response.error()));
});
