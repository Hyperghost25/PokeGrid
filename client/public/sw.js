const CACHE_NAME = 'pokegrid-assets-v1';

const SKIP_CACHE_PREFIXES = ['/api/admin/', '/api/organiser/', '/api/league/stream', '/ws'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['/']).catch(() => undefined))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function shouldCacheUrl(url) {
  if (url.origin !== self.location.origin) return false;
  for (const prefix of SKIP_CACHE_PREFIXES) {
    if (url.pathname.startsWith(prefix)) return false;
  }
  if (url.pathname.startsWith('/api/')) return false;
  return (
    url.pathname === '/' ||
    url.pathname === '/world.json' ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/data/') ||
    url.pathname.startsWith('/wasm/')
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Never intercept or cache organiser/admin endpoints, SSE streams, or WebSockets.
  if (url.origin !== self.location.origin) return;
  for (const prefix of SKIP_CACHE_PREFIXES) {
    if (url.pathname.startsWith(prefix)) return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/')))
    );
    return;
  }

  if (!shouldCacheUrl(url)) return;

  // Cache-first for static outdoor assets so reloads in weak signal are instant.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok) {
        await cache.put(req, res.clone());
      }
      return res;
    })
  );
});
