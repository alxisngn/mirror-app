// IMPORTANT: Bump CACHE_NAME (e.g. "mirror-v2", "mirror-v3") every time you
// change any file listed in PRECACHE_URLS. Otherwise, the browser and iPhone
// Home Screen app will keep serving the old cached version.
const CACHE_NAME = "mirror-v1";

// Only include files that exist right now. If any URL returns 404,
// cache.addAll() fails and the Service Worker will not install.
// Future phases will add: ./content.json, ./js/db.js, ./js/dateutil.js,
// ./js/i18n.js, ./js/chat.js, ./js/history.js, ./js/backup.js, ./js/lock.js.
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/style.css",
  "./js/app.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }

  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request);
    })
  );
});

// TODO (Phase 15): Implement 'push' event to show daily reminder notifications.
// self.addEventListener("push", (event) => {});

// TODO (Phase 15): Implement 'notificationclick' event to focus or open the app.
// self.addEventListener("notificationclick", (event) => {});