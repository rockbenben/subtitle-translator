import { assetFile, cacheName, isOfflinePage } from "./offline-pages.js";
const asset = new RegExp("^/_next/static/" + assetFile + "$");

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

async function cached(path) {
  return caches.match(path, { cacheName, ignoreVary: true }).catch(() => undefined);
}

async function staticFile(request, path) {
  const response = await cached(path);
  if (!response) return fetch(request);
  // Keep the original URL fragment containing Turbopack's worker bootstrap parameters.
  if (request.destination === "worker") return new Response(response.body, { headers: response.headers });
  return response;
}

async function navigate(request, path) {
  try {
    const response = await fetch(request);
    if (response.status < 500) return response;
    return await cached(path) ?? response;
  } catch {
    return await cached(path) ?? Response.error();
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname.replace(/\/$/, "");
  if (request.mode === "navigate" && isOfflinePage(path)) {
    event.respondWith(navigate(request, path));
  } else if (asset.test(path)) {
    const source = request.referrer && new URL(request.referrer).pathname.replace(/\/$/, "");
    if (source && !isOfflinePage(source) && !asset.test(source)) return;
    event.respondWith(staticFile(request, path));
  }
});
