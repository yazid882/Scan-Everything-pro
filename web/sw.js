/* Scan Everything Pro — service worker (PWA).
   Cache-first app shell so the installed app works offline after first load.
   Rules:
   - Only same-origin GET requests are handled. Cross-origin traffic
     (Tesseract.js CDN + OCR language packs, translation API, ads) always
     goes to the network and is NEVER cached here — so no translation
     responses and no user documents ever land in the SW cache.
   - The Arabic/Latin OCR language packs are cached by Tesseract itself in
     IndexedDB; SW updates only delete old "se-pro-shell-*" caches and
     never touch IndexedDB or localStorage (library, signatures, packs). */
"use strict";

var CACHE = "se-pro-shell-v1.0.0-pwa1";
var SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/style.css",
  "./js/logic.js",
  "./js/i18n.js",
  "./js/native.js",
  "./js/app.js",
  "./js/vendor/pdf-lib.min.js",
  "./js/vendor/pdf.min.js",
  "./js/vendor/pdf.worker.min.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // Only our own old shell caches; never IndexedDB/localStorage.
        if (key.indexOf("se-pro-shell-") === 0 && key !== CACHE)
          return caches.delete(key);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // network-only, uncached

  if (req.mode === "navigate") {
    // Network-first for navigations (fresh shell when online),
    // cached index as the offline fallback.
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put("./index.html", copy); });
        return res;
      }).catch(function () {
        return caches.match("./index.html", { ignoreSearch: true });
      })
    );
    return;
  }

  // Cache-first for the app shell assets; runtime-cache same-origin GETs
  // (static files only — documents live in IndexedDB, never fetched).
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok && res.type === "basic") {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      });
    })
  );
});
