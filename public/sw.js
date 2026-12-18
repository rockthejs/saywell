// Saywell service worker: makes the app installable and quick to open.
// It only ever caches the app's own code and icons. API calls, speech and anything
// with meeting content go straight to the network and are never stored.
const VERSION = "saywell-v32";
const SHELL = ["/app", "/css/app.css", "/js/app.js", "/js/api.js", "/js/live.js", "/js/dictate.js", "/js/capture.js",
  "/js/local-speech.js", "/js/engine.js", "/js/cleanup.js", "/js/briefs.js", "/js/meetings.js", "/js/pcm-worklet.js", "/js/files.js",
  "/icons/icon-192.png", "/icons/icon.svg", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/") || url.pathname === "/sw.js") return;
  if (!SHELL.includes(url.pathname) && !url.pathname.startsWith("/icons/")) return;
  // Network first so updates land straight away; the cache is only for when the network is slow or gone.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || Response.error()))
  );
});
