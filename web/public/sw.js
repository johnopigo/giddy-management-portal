/* ORA portal service worker.
 * Caches only the app shell (index.html, the hashed /assets/* bundles, icons and images) so the
 * installed app opens fast and shows its frame when the network drops.
 * It NEVER touches /api/* or /files/* (sign-in, sessions, data, signed attachment links): those
 * always go straight to the server and are never stored. Non-GET requests and other sites
 * (e.g. Google Fonts) are left alone too.
 * Bump VERSION only when this file's caching rules change; app updates need no bump because
 * pages are fetched network-first and bundles have content-hashed names. */
const VERSION = 'v1';
const SHELL = `ora-shell-${VERSION}`;
const ASSETS = `ora-assets-${VERSION}`;
const MAX_ASSETS = 80;
const PRECACHE = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/ora-logo.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .catch(() => undefined) // a missing file must not block the install
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ora-') && k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function neverCache(url) {
  return url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname.startsWith('/files/');
}

const OFFLINE_HTML = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ORA - offline</title><body style="font-family:system-ui,sans-serif;background:#f8f4eb;color:#2b2317;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center">
<div><h1 style="font-size:1.3rem">You're offline</h1><p>The ORA portal needs an internet connection. Check your connection and try again.</p>
<button onclick="location.reload()" style="padding:10px 18px;border-radius:10px;border:0;background:#7a5c28;color:#fff;font-size:1rem">Try again</button></div>`;

async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    // Keep the latest shell for offline use. index.html holds no user data (the SPA loads that from /api).
    if (response.ok && response.type === 'basic' && !response.redirected) {
      const copy = response.clone();
      caches.open(SHELL).then((cache) => cache.put('/', copy));
    }
    return response;
  } catch {
    const cached = await caches.match('/', { cacheName: SHELL });
    return cached || new Response(OFFLINE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSETS; i += 1) await cache.delete(keys[i]);
}

async function handleAsset(request, url) {
  const cache = await caches.open(ASSETS);
  const cached = await cache.match(request);
  // Hashed bundles never change: cache-first. Other files (icons, images): serve cached, refresh in background.
  if (cached && url.pathname.startsWith('/assets/')) return cached;
  const network = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).then(() => trim(cache));
    }
    return response;
  });
  if (cached) {
    network.catch(() => undefined);
    return cached;
  }
  return network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || neverCache(url)) return;
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (/\.(js|css|png|jpg|jpeg|webp|svg|ico|woff2?|webmanifest)$/.test(url.pathname)) {
    event.respondWith(handleAsset(request, url));
  }
});
