const BUILD_PREFIX = 'pond-build-';
const META_CACHE = 'pond-meta';
const CURRENT_KEY = '/__pond/current';
const MANIFEST_KEY = '/__pond/manifest';
const VERSION_URL = '/api/client-version';

const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const buildCache = version => BUILD_PREFIX + version;

let current;

async function getCurrent() {
  if (current === undefined) {
    const stored = await (await caches.open(META_CACHE)).match(CURRENT_KEY);
    current = stored ? ((await stored.json()).version ?? null) : null;
  }
  return current;
}

async function setCurrent(version) {
  await (await caches.open(META_CACHE)).put(CURRENT_KEY, json({ version }));
  current = version;
}

async function fetchManifest() {
  const res = await fetch(VERSION_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Version check failed: ${res.status}`);
  const manifest = await res.json();
  if (!manifest?.version || !Array.isArray(manifest.files) || !manifest.files.includes('/index.html'))
    throw new Error('The server has no downloadable build');

  return manifest;
}

async function isDownloaded(version) {
  if (!(await caches.has(buildCache(version)))) return false;
  return Boolean(await (await caches.open(buildCache(version))).match(MANIFEST_KEY));
}

async function downloadBuild(manifest) {
  if (await isDownloaded(manifest.version)) return;
  const cache = await caches.open(buildCache(manifest.version));

  await Promise.all(
    manifest.files.map(async path => {
      const res = await fetch(path, { cache: 'no-cache' });
      if (!res.ok || res.redirected) throw new Error(`Failed to download ${path}: ${res.status}`);
      await cache.put(path, res);
    })
  );

  const after = await fetchManifest();
  if (after.version !== manifest.version) {
    await caches.delete(buildCache(manifest.version));
    throw new Error('The server switched builds during the download');
  }
  await cache.put(MANIFEST_KEY, json(manifest));
}

const downloads = new Map();

function download(manifest) {
  if (!downloads.has(manifest.version))
    downloads.set(
      manifest.version,
      downloadBuild(manifest).finally(() => downloads.delete(manifest.version))
    );

  return downloads.get(manifest.version);
}

async function deleteBuildsExcept(keep) {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter(name => name.startsWith(BUILD_PREFIX) && !keep.some(v => v && name === buildCache(v)))
      .map(name => caches.delete(name))
  );
}

async function update() {
  const manifest = await fetchManifest();
  const version = await getCurrent();
  if (manifest.version !== version) {
    await deleteBuildsExcept([version, manifest.version]);
    await download(manifest);
    await setCurrent(manifest.version);
  }
  await deleteBuildsExcept([manifest.version]);
  return { version: manifest.version };
}

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      if (!(await getCurrent())) {
        const manifest = await fetchManifest();
        await download(manifest);
        await setCurrent(manifest.version);
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (event.data?.type !== 'update' || !port) return;
  event.waitUntil(
    update().then(
      result => port.postMessage({ ok: true, ...result }),
      error => port.postMessage({ ok: false, error: String(error?.message ?? error) })
    )
  );
});

const isPage = (request, url) => request.mode === 'navigate' && !/\.[^/]*$/.test(url.pathname);

async function fromBuild(request, url) {
  const version = await getCurrent().catch(() => null);
  if (version) {
    const cache = await caches.open(buildCache(version));
    const cached = await cache.match(isPage(request, url) ? '/index.html' : url.pathname);
    if (cached) return cached;
  }
  return fetch(request);
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  event.respondWith(fromBuild(request, url));
});
