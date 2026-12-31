import { isTauriRuntime } from "@/app/desktop/externalLink";
import { locales } from "@/i18n/locales";
import { assetFile, cacheName, indexPath, pageGroups, offlinePagePath } from "../../../public/offline-pages.js";

type PageGroup = keyof typeof pageGroups;
const assetReference = new RegExp("(?:static/|\\.\\./)(" + assetFile + ")\\b", "g");
const preparations = new Map<string, Promise<void>>();

async function load(path: string) {
  const response = await fetch(path, { credentials: "omit", cache: "no-cache", signal: AbortSignal.timeout(30_000) });
  if (!response.ok || new URL(response.url).origin !== location.origin) throw new Error(path);
  return response;
}

async function preparePages(locale: string, group: PageGroup) {
  const { tools, requireWorker } = pageGroups[group];
  const cache = await caches.open(cacheName);
  const pages = tools.map(tool => offlinePagePath(locale, tool));
  const index = indexPath + locale + (group === "translation" ? "" : "/" + group);
  const existing = new Set((await cache.keys()).map(key => new URL(key.url).pathname));
  const previous: string[] = await (await cache.match(index))?.json() ?? [];
  const complete = previous.length && [...pages, ...previous].every(path => existing.has(path));
  if (complete && !navigator.onLine) return;

  const assets = new Set<string>();
  const queue: string[] = [];
  // Turbopack also names lazy imports and dedicated worker dependencies inside JS chunks.
  function discover(text: string) {
    for (const match of text.matchAll(assetReference)) {
      const path = "/_next/static/" + match[1];
      if (!assets.has(path)) queue.push(path);
      assets.add(path);
    }
  }

  const documents = await Promise.all(pages.map(async path => {
    const response = await load(path);
    const html = await response.clone().text();
    if (new URL(response.url).pathname.replace(/\/$/, "") !== path ||
        !html.includes("/_next/static/chunks/") || !html.includes(path)) throw new Error(path);
    discover(html);
    return { path, response };
  })).catch(error => {
    if (!complete) throw error;
    return [];
  });
  if (!documents.length) return;
  if (complete && queue.every(path => previous.includes(path))) {
    for (const { path, response } of documents) await cache.put(path, response);
    return;
  }

  while (queue.length) {
    await Promise.all(queue.splice(0, 8).map(async path => {
      const stored = existing.has(path) && await cache.match(path, { ignoreVary: true });
      const response = stored || await load(path);
      if (response.headers.get("Content-Type")?.includes("text/html")) throw new Error(path);
      if (/\.(js|css)$/.test(path)) discover(await response.clone().text());
      if (!stored) await cache.put(path, response);
    }));
  }
  if (requireWorker && ![...assets].some(path => path.includes("turbopack-worker-"))) throw new Error("Missing page worker");
  for (const { path, response } of documents) await cache.put(path, response);
  await cache.put(index, new Response(JSON.stringify([...assets])));

  if (!navigator.locks) return;
  for (const key of existing) {
    if (key.startsWith(indexPath) && key !== index) {
      const paths: string[] = await (await cache.match(key))?.json() ?? [];
      for (const path of paths) assets.add(path);
    }
  }
  for (const key of existing) {
    if (key.startsWith("/_next/static/") && !assets.has(key)) await cache.delete(key);
  }
}

async function install(locale: string, group: PageGroup) {
  const worker = "/translation-sw.js";
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (registration?.active && new URL(registration.active.scriptURL).pathname !== worker) {
    throw new Error("Another service worker already controls this origin");
  }
  if (!registration?.active || navigator.onLine) {
    await navigator.serviceWorker.register(worker, { type: "module", updateViaCache: "none" }).catch(error => {
      if (!registration?.active) throw error;
    });
    await navigator.serviceWorker.ready;
  }
  if (navigator.locks) await navigator.locks.request(cacheName, () => preparePages(locale, group));
  else await preparePages(locale, group);
}

export async function prepareOfflinePages(group: PageGroup) {
  if (isTauriRuntime()) return;
  const path = location.pathname.replace(/\/$/, "");
  const locale = locales.find(code => pageGroups[group].tools.some(tool => offlinePagePath(code, tool) === path));
  if (process.env.NODE_ENV === "development" || !locale || !navigator.serviceWorker) {
    throw new Error("Offline pages require a production build with service worker support");
  }
  const key = group + "/" + locale;
  let preparation = preparations.get(key);
  if (!preparation) {
    preparation = install(locale, group).catch(error => {
      preparations.delete(key);
      throw error;
    });
    preparations.set(key, preparation);
  }
  await preparation;
}
