// Bump CACHE_NAME every time any precached file is added or modified
// so browsers and iOS Home Screen PWA fetch the latest version.
const CACHE_NAME = "mirror-v12";

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./content.json",
  "./css/style.css",
  "./js/api.js",
  "./js/app.js",
  "./js/backup.js",
  "./js/chat.js",
  "./js/dateutil.js",
  "./js/db.js",
  "./js/history.js",
  "./js/i18n.js",
  "./js/lock.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
      .catch((err) => {
        console.error("[sw] Precache failed:", err);
        throw err;
      })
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
      .catch((err) => {
        console.error("[sw] Activate cleanup failed:", err);
      })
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

      return fetch(event.request).catch((err) => {
        if (event.request.mode === "navigate") {
          return caches.match("./index.html");
        }
        console.error("[sw] Fetch failed offline:", event.request.url, err);
        throw err;
      });
    })
  );
});

// Phase 15: handle incoming Web Push notifications here
// self.addEventListener("push", (event) => { ... });

// Phase 15: focus or open the app when the user taps a notification
// self.addEventListener("notificationclick", (event) => { ... });