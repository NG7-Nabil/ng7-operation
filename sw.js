/* NG7 // OPERATION service worker — offline cache for the static site.
   Relative paths only: works from any static host or subpath.
   v10 audit: code/navigation are NETWORK-FIRST (cache fallback) so a
   published update reaches the phone on next open instead of being
   trapped behind the old cache until a manual refresh; icons/vendor
   stay cache-first. Offline still works from cache. */
const CACHE = 'ng7-operation-v10';
const ASSETS = [
  '.', 'index.html', 'styles.css', 'app.js', 'logic.js',
  'vendor/three.min.js', 'vendor/cannon-es.js', 'physics.js', 'gait.js',
  'character.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
function putCopy(req, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const isCode = e.request.mode === 'navigate' ||
    ((/\.(html|js|css|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/')) &&
     url.pathname.indexOf('/vendor/') === -1);
  if (isCode) {
    /* network-first with a short timeout: fresh code when online,
       cached code when offline/slow — never a hung black screen */
    e.respondWith(
      Promise.race([
        fetch(e.request).then((res) => putCopy(e.request, res)),
        new Promise((resolve) => setTimeout(() => resolve(null), 3500))
      ]).then((res) => res ||
        caches.match(e.request, { ignoreSearch: true })
          .then((hit) => hit || fetch(e.request).then((r) => putCopy(e.request, r)))
      ).catch(() =>
        caches.match(e.request, { ignoreSearch: true })
          .then((hit) => hit || caches.match('index.html'))
      )
    );
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) =>
      hit || fetch(e.request).then((res) => putCopy(e.request, res))
        .catch(() => caches.match('index.html'))
    )
  );
});
