/* global clients */
// MyCoinwise PWA worker. Keep the offline cache limited to same-origin app
// shell resources; API responses and user data must always come from the server.
const CACHE_NAME = 'mycoinwise-v5';
const APP_SHELL = ['/index.html'];
const MAX_STATIC_ENTRIES = 120;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

async function cacheStaticResponse(request, response) {
  if (!response || response.status !== 200 || response.type === 'opaque') return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response.clone());
  const keys = await cache.keys();
  const assets = keys.filter((key) => new URL(key.url).pathname.startsWith('/assets/'));
  await Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_STATIC_ENTRIES)).map((key) => cache.delete(key)));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Cross-origin resources, API calls, and development/HMR traffic bypass SW.
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/@')
  ) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match('/index.html')) || Response.error())
    );
    return;
  }

  if (!url.pathname.startsWith('/assets/')) return;
  const cachedResponse = caches.match(request);
  const networkResponse = fetch(request);
  event.waitUntil(
    networkResponse.then((response) => cacheStaticResponse(request, response)).catch(() => {})
  );
  event.respondWith(cachedResponse.then((cached) => cached || networkResponse));
});

// Push notifications for budget alerts
self.addEventListener('push', (event) => {
  const data = event.data?.json() || { title: 'MyCoinwise', body: 'Budget alert!' };
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'mycoinwise-alert',
      vibrate: [200, 100, 200],
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow('/'));
});
