// Service worker (W29): keeps the app shell (page, scripts, styles, icons, basemap fonts and
// icons) so the site opens offline and can be installed as an app. Registered by main.ts in
// production builds only.
//
// Map tiles (*.pmtiles) are never cached here: they come as byte ranges, which the Cache API
// can't store. Offline, the map stays blank, but the parked-car card still works (its data
// is in localStorage).
//
// Bump VERSION to drop every cached file (e.g. after changing this file's rules).

const VERSION = "v2"; // v2: W31 redesign (new icons, NYC mask)
const CACHE = `app-shell-${VERSION}`;
const SCOPE = new URL(self.registration.scope);
const INDEX = new URL("./", SCOPE).href;

const SHELL = [
  INDEX,
  new URL("manifest.webmanifest", SCOPE).href,
  new URL("icons/icon-192.png", SCOPE).href,
  new URL("icons/icon.svg", SCOPE).href,
  new URL("favicon.svg", SCOPE).href,
];

// Scripts load with `crossorigin`, so their requests carry an Origin header, and servers may
// answer with "Vary: Origin". The cached copies were fetched without it; match by URL alone.
const MATCH = { ignoreVary: true };

// Files with a content hash in their name never change, so the cached copy is always right.
const IMMUTABLE = /\/assets\//;
// Static files that change rarely: cached copy first, refreshed in the background.
const STATIC =
  /\/(basemap|icons|sample)\/|\.webmanifest$|\/favicon\.svg$|\/nyc-mask\.geojson$/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      // The built page names its hashed scripts and styles; cache those too.
      const page = await (await cache.match(INDEX, MATCH))?.text();
      const assets = [
        ...(page ?? "").matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g),
      ].map((m) => new URL(m[1], SCOPE).href);
      await cache.addAll([...new Set(assets)]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("app-shell-") && key !== CACHE) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
    })(),
  );
});

// The page sends files it loads that index.html doesn't name (MapLibre's worker), so they
// are offline from the first visit on. Same-site files only.
self.addEventListener("message", (event) => {
  const urls = event.data?.type === "cache" ? event.data.urls : null;
  if (!Array.isArray(urls)) return;
  const own = urls
    .map((u) => new URL(u, SCOPE))
    .filter((u) => u.origin === SCOPE.origin)
    .map((u) => u.href);
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(own)));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== SCOPE.origin ||
    request.headers.has("range") ||
    url.pathname.endsWith(".pmtiles")
  ) {
    return; // Let the browser handle it as usual.
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, INDEX));
  } else if (IMMUTABLE.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
  } else if (STATIC.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});

/** The page: the newest from the network, the cached copy when offline. */
async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(fallbackUrl, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(fallbackUrl, MATCH);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, MATCH);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, MATCH);
  const refresh = fetch(request).then(async (response) => {
    if (response.ok) await cache.put(request, response.clone());
    return response;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => undefined));
    return cached;
  }
  return refresh;
}
