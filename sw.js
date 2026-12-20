/* =========================================================
   Namima - Service Worker
   - Precaches the ambient app shell, local JS, profiles, docs, and icons.
   - Keeps cache cleanup scoped to namima cache names only.
   - Network-first for HTML and profile/docs metadata.
   - Warms the two pinned scripts on install and retries on use.
========================================================= */

const CACHE_PREFIX = "namima-pwa";
const VERSION = `${CACHE_PREFIX}-v15`;
const STATIC_CACHE = `${VERSION}-static`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
const SCOPE_URL = new URL(self.registration.scope);
const CDN_SCRIPTS = [
  "https://cdn.jsdelivr.net/npm/p5@1.9.3/lib/p5.min.js",
  "https://cdn.jsdelivr.net/npm/tone@14.8.49/build/Tone.js"
];

const PRECACHE_URLS = [
  "./",
  "index.html",
  "startup.js?v=stack-15",
  "audio.js?v=stack-15",
  "music-session-adapter.js?v=stack-15",
  "scenery.js?v=stack-15",
  "sketch.js?v=stack-15",
  "manifest.webmanifest",
  "profiles/mood-profiles.json",
  "exports/namima-shape-ambient.json",
  "docs/README.md",
  "icons/icon-96.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-512-maskable.png",
  "icons/apple-touch-icon.png"
];

async function installShell() {
  const cache = await caches.open(STATIC_CACHE);
  // Keep the previous worker active if an update is missing its shell.
  await Promise.all(PRECACHE_URLS.map(async (url) => {
    try {
      await cache.add(new Request(new URL(url, SCOPE_URL), { cache: "reload" }));
    } catch (error) {
      if (url === "index.html" || url.includes(".js?v=")) throw error;
      console.warn("[Namima SW] precache miss:", url, error);
    }
  }));
  // First visit loaded the CDN scripts before this worker could see them.
  // Reuse the HTTP cache. A CDN outage mustn't block a local update.
  const runtime = await caches.open(RUNTIME_CACHE);
  const older = (await caches.keys()).filter(name => name.startsWith(CACHE_PREFIX + "-") && name.endsWith("-runtime") && name !== RUNTIME_CACHE);
  await Promise.all(CDN_SCRIPTS.map(async (url) => {
    const request = new Request(url, { mode: "cors", credentials: "omit", cache: "force-cache" });
    for (const name of older) {
      const saved = await (await caches.open(name)).match(request);
      if (saved?.ok) return runtime.put(request, saved).catch(() => {});
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try { await runtime.add(new Request(request, { signal: controller.signal })); }
    catch { /* Retry when the script is requested. */ }
    finally { clearTimeout(timer); }
  }));
  await self.skipWaiting();
}

self.addEventListener("install", (event) => {
  event.waitUntil(installShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

function isLocalAppUrl(url) {
  return url.origin === self.location.origin && url.pathname.startsWith(SCOPE_URL.pathname);
}

function isHtmlRequest(request) {
  return request.mode === "navigate" ||
    (request.method === "GET" && request.headers.get("accept")?.includes("text/html"));
}

function isMetadataRequest(url) {
  return isLocalAppUrl(url) &&
    (url.pathname.includes("/profiles/") || url.pathname.includes("/exports/") || url.pathname.includes("/docs/"));
}

async function matchCachedRequest(request, options = {}) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached || !options.ignoreSearch) return cached;
  return cache.match(request, { ignoreSearch: true });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.headers.get("range")) return;

  const url = new URL(request.url);

  if (CDN_SCRIPTS.includes(url.href)) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
        return response;
      })
    );
    return;
  }

  if (!isLocalAppUrl(url)) return;

  if (isHtmlRequest(request) || isMetadataRequest(url)) {
    // Bookmarks select a scene in JS. Keep one shell, not a copy per query.
    const entry = url.pathname === SCOPE_URL.pathname || url.pathname === new URL("index.html", SCOPE_URL).pathname;
    const key = entry ? new URL("index.html", SCOPE_URL).href : request;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.put(key, copy)).catch(() => {}));
          }
          return response;
        })
        .catch(() => matchCachedRequest(key, { ignoreSearch: true }).then((cached) => cached || Response.error()))
    );
    return;
  }

  event.respondWith(
    matchCachedRequest(request, { ignoreSearch: !url.searchParams.has("v") }).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy)).catch(() => {}));
        }
        return response;
      });
    })
  );
});
