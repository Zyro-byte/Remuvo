// Keeps the app itself available offline. The AI models have their own cache.
const CACHE = "remuvo-shell-v2";
const LIMIT = 60;

const isShell = (url) =>
  url.origin === location.origin && (url.pathname === "/" || url.pathname === "/theme.js" || /^\/(assets|fonts)\//.test(url.pathname));

async function save(request, response) {
  if (!response.ok) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
  // Old builds leave files behind, so drop the oldest ones.
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - LIMIT)).map((key) => cache.delete(key)));
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith("remuvo-shell-") && name !== CACHE).map((name) => caches.delete(name)));
  await self.clients.claim();
})()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !isShell(url)) return;
  const keep = (response) => {
    event.waitUntil(save(request, response.clone()).catch(() => {}));
    return response;
  };
  if (url.pathname === "/") {
    // Newest page when online, the saved one when not.
    event.respondWith(fetch(request).then(keep).catch(async () => (await caches.match("/")) ?? Response.error()));
  } else {
    event.respondWith(caches.match(request).then((saved) => saved ?? fetch(request).then(keep)));
  }
});

// The page lists what it loaded before this worker was in control.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "cache") return;
  event.waitUntil(Promise.all(event.data.urls.map(async (address) => {
    const url = new URL(address, location.origin);
    if (!isShell(url) || (await caches.match(url.href))) return;
    await save(url.href, await fetch(url.href));
  })).catch(() => {}));
});
