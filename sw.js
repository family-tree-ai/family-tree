/* Service Worker for My Family Tree PWA (Issue #30)
 *
 * Caching strategy:
 * - Relative scope (`./`) so it works identically on `/` (production) and `/dev/` (develop).
 * - STRICT PRIVACY RULE: Never cache or intercept Supabase API, Auth, Storage, Edge Functions,
 *   or any non-GET requests. Private family data and auth tokens stay strictly out of SW caches.
 * - Navigations: Network-first with cached app shell (`./index.html`) fallback when offline.
 * - Same-origin static assets (JS/CSS/icons/manifest/fonts): Stale-while-revalidate.
 */

const CACHE_NAME = 'family-tree-shell-v1';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './logo-64.png',
  './logo-256.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png',
];

function isCacheableAssetRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  // Never cache Supabase or API/auth/storage paths if ever proxied on same origin
  if (/\/(rest|auth|storage|functions|realtime)\/v\d+\//i.test(url.pathname)) return false;
  return /\.(js|css|png|jpg|jpeg|webp|svg|ico|woff2?|webmanifest|html)$/i.test(url.pathname) || url.pathname.endsWith('/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Strictly bypass cross-origin APIs (Supabase, Google Fonts, AI providers, Turnstile, etc.)
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network-first, falling back to cached app shell offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then((cached) => cached || caches.match('./'))),
    );
    return;
  }

  // Same-origin static assets: stale-while-revalidate
  if (isCacheableAssetRequest(request)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const networkFetch = fetch(request)
            .then((res) => {
              if (res.ok && res.type === 'basic') {
                cache.put(request, res.clone()).catch(() => undefined);
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        }),
      ),
    );
  }
});
