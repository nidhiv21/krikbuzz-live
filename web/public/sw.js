// Offline shell and wicket alerts. The scorecard itself is saved by the app in localStorage,
// so offline the page opens from here and shows the last score it saw.
const CACHE = 'krikbuzz-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const page = await fetch('/', { cache: 'no-cache' });
    await cache.put('/', page.clone());
    const urls = [...(await page.text()).matchAll(/(?:src|href)="(\/(?:assets\/|icon|manifest)[^"]+)"/g)].map((m) => m[1]);
    await cache.addAll(urls);
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(request, { signal: AbortSignal.timeout(4000) });
        if (fresh.ok) event.waitUntil(cache.put('/', fresh.clone()));
        return fresh;
      } catch {
        return (await cache.match('/')) ?? Response.error();
      }
    })());
    return;
  }
  // Built files have a hash in their name, so a cached copy is always the right one.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icon')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      const fresh = await fetch(request);
      if (fresh.ok) event.waitUntil(cache.put(request, fresh.clone()));
      return fresh;
    })());
  }
});

self.addEventListener('message', (event) => {
  // Files the page loaded before this worker took over (fonts, mostly).
  if (event.data?.type === 'cache') event.waitUntil(caches.open(CACHE).then((c) => c.addAll(event.data.urls)));
});

self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(self.registration.showNotification(data.title ?? 'Krikbuzz Live', {
    body: data.body, tag: data.tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: data.url ?? '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return open ? open.focus() : self.clients.openWindow(event.notification.data.url);
  })());
});
