// WattNu service worker: app shell gecached, de rest network-first met de cache als terugval.
// D18/D21: de voorspelling komt niet meer uit /forecast.json maar uit /api/forecast (met een
// apparaattoken). Die mag hier gewoon in de cache als offline terugval; de app bewaart hem
// daarnaast zelf op het toestel (src/lib.ts).
const VERSION = "wattnu-v3";
const SHELL = ["/", "/manifest.json", "/icon-192.png", "/icon-512.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  // Data en HTML: network first, zodat een nieuwe deploy of voorspelling meteen meekomt; de cache is
  // alleen de offline terugval. Alleen gelukte antwoorden bewaren: een 401 (verlopen apparaattoken)
  // of een 429 in de cache zou offline als "het antwoord" terugkomen.
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match("/") : undefined)))
  );
});

// Pushmeldingen (zie app/api/push): één melding per dag, klik opent de app op het juiste tabblad.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "WattNu", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "WattNu", {
    body: d.body || "", tag: d.tag || "wattnu", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: d.url || "/" }, renotify: false,
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => x.url.startsWith(self.location.origin));
    return c ? c.focus().then(() => c.navigate ? c.navigate(url) : undefined) : self.clients.openWindow(url);
  }));
});
