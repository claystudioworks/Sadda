// Sadda PWA Service Worker
//
// App-shell only: precached shell + versioned cleanup. Everything else
// (API JSON, media streams, range requests) bypasses the worker so it can
// never serve stale data, balloon CacheStorage with blobs, or break
// seeking by caching 206 partial responses (cache.put rejects those with
// an unhandled rejection).
const CACHE_NAME = 'sadda-v2';
// Vite fingerprints the stylesheet; the fetch handler caches it on first load.
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    }).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

function isCacheableShell(request) {
  try {
    const url = new URL(request.url);
    // Same-origin shell assets only: no API hosts, no media, no ranges.
    if (url.origin !== self.location.origin) return false;
    if (request.headers.has('range')) return false;
    const path = url.pathname.toLowerCase();
    if (/\.(mp3|mp4|m4a|ogg|opus|wav|webm|flac)$/.test(path)) return false;
    if (path.startsWith('/api/')) return false;
    const dest = request.destination;
    // Perf D10: documents + scripts + styles + fonts only. Images, audio,
    // and video bypass the worker so the browser HTTP cache owns them
    // (no double caching, no SW revalidation per image load).
    if (dest === 'image' || dest === 'audio' || dest === 'video') return false;
    return dest === 'document' || dest === 'style' || dest === 'script' ||
      dest === 'font' || dest === '';
  } catch {
    return false;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !isCacheableShell(request)) return;
  // Stale-while-revalidate for shell assets: instant + self-healing.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && !networkResponse.headers.has('content-range')) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, clone).catch(() => undefined);
          });
        }
        return networkResponse;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
