const ROOT = self.registration.scope;
const ENTRY = new URL('index.html', ROOT).href;
const CACHE = 'fitting-room-shell-v3:' + ROOT;
const ASSETS = new Set((self.appAssets || []).map(path => new URL(path, ROOT).href));
const MODELS = ['a', 'b'].flatMap(id => ['.glb', '-normal.webp', '-ao.webp'].map(suffix =>
  new URL('models/mannequin-' + id + suffix, ROOT).href));
const VERSIONED = new Set(self.modelQuery ? MODELS.map(url => url + self.modelQuery) : []);
const EXTRAS = [
  ...['manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'].map(path => new URL(path, ROOT).href),
  ...(VERSIONED.size ? VERSIONED : MODELS),
];

function isHashedAsset(url) {
  return /^assets\/[^/?]+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(url.href.slice(ROOT.length));
}

async function install() {
  const cache = await caches.open(CACHE);
  // The first page loaded before the worker controlled it. Commit the
  // matching HTML and chunks together, never a new HTML file on its own.
  await cache.addAll([new Request(ROOT, { cache: 'no-cache' }), ...ASSETS]);
  // A missing map or second figure must not invalidate a usable room.
  await Promise.allSettled(EXTRAS.map(async url => {
    if (VERSIONED.has(url) && await caches.match(url, { cacheName: CACHE })) return;
    await cache.add(url);
  }));
}

self.addEventListener('install', event => event.waitUntil(install()));

async function activate() {
  const cache = await caches.open(CACHE);
  const old = (await cache.keys()).filter(req => {
    const url = new URL(req.url);
    if (MODELS.includes(url.origin + url.pathname)) return !EXTRAS.includes(req.url);
    return isHashedAsset(url) && !ASSETS.has(req.url);
  });
  await Promise.all(old.map(req => cache.delete(req)));
  // CacheStorage is shared by every app on this origin.
  await Promise.all(['fitting-room-shell-v1', 'fitting-room-shell-v2'].map(name => caches.delete(name)));
  await self.clients.claim();
}

self.addEventListener('activate', event => event.waitUntil(activate()));

async function offlineReady() {
  const cache = await caches.open(CACHE);
  const saved = new Set((await cache.keys()).map(req => req.url));
  if (!ASSETS.size || ![ROOT, ...ASSETS].every(url => saved.has(url))) return false;
  // A model might have been unavailable at install time. Retry only
  // missing files, not the entire download, on subsequent visits.
  const missing = EXTRAS.filter(url => !saved.has(url));
  if (missing.length) await cache.addAll(missing);
  return true;
}

self.addEventListener('message', event => {
  if (event.data !== 'check-offline' || !event.source) return;
  event.waitUntil(offlineReady().catch(() => false).then(ready => {
    if (ready) event.source.postMessage('offline-ready');
  }));
});

async function serve(event, page, hashed) {
  const { request } = event;
  const cached = () => caches.match(page ? ROOT : request, { cacheName: CACHE }).catch(() => undefined);
  if (hashed) {
    const hit = await cached();
    if (hit) return hit;
  }

  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const hit = await cached();
    if (hit) return hit;
    throw error;
  }
  if (response.status >= 500) return (await cached()) || response;
  // Pages are updated at install time only, along with their dependencies.
  if (!page && response.status === 200 && response.type === 'basic') {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {
      // A full cache must not break online use.
    }));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.href.startsWith(ROOT)) return;
  const path = url.origin + url.pathname;
  const page = path === ROOT || path === ENTRY;
  const hashed = isHashedAsset(url) || VERSIONED.has(url.href);
  if (!page && !hashed && !EXTRAS.includes(url.href)) return;
  event.respondWith(serve(event, page, hashed));
});
