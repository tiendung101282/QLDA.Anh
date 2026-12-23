const CACHE_NAME = 'field-cam-v30';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/db.js',
  './js/gps.js',
  './js/exif.js',
  './js/sketch.js',
  './js/camera.js',
  './js/stamp.js',
  './js/drag_reorder.js',
  './js/backup.js',
  './js/pdf.js',
  './js/docx.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'no-cache' })).then((resp) => {
            if (!resp.ok) throw new Error(`Failed to cache ${url}: ${resp.status}`);
            return cache.put(url, resp);
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Don't intercept external APIs (e.g. Nominatim reverse geocode)
  if (url.origin !== self.location.origin) {
    return;
  }

  const isNav = event.request.mode === 'navigate';
  const isAppShell =
    isNav ||
    url.pathname.endsWith('/') ||
    /\.(html|css|js|webmanifest)$/i.test(url.pathname);

  if (isAppShell) {
    // Network-First: always fetch newest code when online; fall back to cache when offline
    event.respondWith(
      fetch(event.request.url, { cache: 'no-cache' })
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          if (isNav) {
            return (await caches.match('./index.html')) || caches.match('./');
          }
          return Response.error();
        })
    );
    return;
  }

  // Static images/icons: Cache-First
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return resp;
      });
    })
  );
});
