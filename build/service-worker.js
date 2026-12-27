/* global build */
// Vite prepends the revision and the exact list of public files for this build.
const scope = self.registration.scope;
const prefix = 'folio:' + encodeURIComponent(scope) + ':';
const cacheName = prefix + build.revision;
const absolute = file => new URL(file, scope).href;
const shell = build.shell.map(absolute);
const readers = build.readers.map(absolute);
const assets = new Set([...shell, ...readers]);
const home = absolute('index.html');

self.addEventListener('install', event => {
  // No skipWaiting: keep the previous shell and its chunks together while a user writes.
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(shell.map(url => new Request(url, { cache: 'reload', redirect: 'error' }))),
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function serveAsset(request, key) {
  let cache;
  try {
    cache = await caches.open(cacheName);
    const hit = await cache.match(key);
    if (hit) return hit;
  } catch {
    // Private browsing and storage pressure must not block network access.
  }
  const response = await fetch(request);
  if (cache && response.status === 200 && !response.redirected && response.type === 'basic') {
    try {
      await cache.put(key, response.clone());
    } catch {
      // Quota exhaustion does not invalidate a successful response.
    }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization') || request.headers.has('range')) return;
  // No query stripping: OAuth callbacks, APIs, sync, exports and third-party URLs pass through.
  const key = request.mode === 'navigate' && request.url === scope ? home : request.url;
  if (assets.has(key)) event.respondWith(serveAsset(request, key));
});

async function prepareReaders(port, download) {
  const cache = await caches.open(cacheName);
  const present = new Set((await cache.keys()).map(request => request.url));
  const queue = readers.filter(url => !present.has(url));
  const total = readers.length;
  let done = total - queue.length;
  const progress = () => port.postMessage({ done, total });
  progress();
  if (!download || !queue.length) return;
  // Bounded requests, resumable after an interrupted download. No input URLs from clients.
  async function next() {
    while (queue.length) {
      const url = queue.shift();
      await cache.add(new Request(url, { redirect: 'error' }));
      done++;
      if (done % 5 === 0 || done === total) progress();
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, next));
  } catch (error) {
    // Stop the other runners from starting further requests on a bad connection.
    queue.length = 0;
    throw error;
  }
}

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (!port || !event.source || !event.source.url.startsWith(scope)) return;
  if (event.data === 'readers:check' || event.data === 'readers:download') {
    event.waitUntil(prepareReaders(port, event.data === 'readers:download')
      .catch(() => port.postMessage({ error: true })));
  }
});
