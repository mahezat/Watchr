// Caches the app shell so it opens instantly. Never touches /api (search) or YouTube.
const VERSION = "watchr-v3";
const SHELL = [
  "/", "/index.html", "/styles.css", "/manifest.webmanifest",
  "/js/app.js", "/js/api.js", "/js/player.js",
  "/fonts/archivo-latin-wdth-normal.woff2", "/fonts/archivo-latin-ext-wdth-normal.woff2",
  "/icons/icon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // Network first, so updates show up; the cache is the fallback when the box is unreachable
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html"))),
  );
});
