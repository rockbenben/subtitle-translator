import { mirrorRoot, verifyFile } from "../../offlineModels";
import { BASE, isModelFile } from "./files";
import { INDEX_SHA256, VERSION } from "./version";

export const INDEX = BASE + "index.json";
export type IndexEntry = [path: string, size: number, gitBlob: string];
export type Catalog = Map<string, { size: number; gitBlob: string }>;

export async function github(path: string, signal: AbortSignal) {
  return json("https://api.github.com/repos/dkaraush/tinytranslate" + path, signal);
}

async function json(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) throw new Error(new URL(url).hostname + " HTTP " + response.status);
  return response.json();
}

export async function tree(version: string, signal: AbortSignal): Promise<IndexEntry[]> {
  const data = await github("/git/trees/" + version + "?recursive=1", signal);
  if (data.truncated || !Array.isArray(data.tree)) throw new Error("Incomplete GitHub tree");
  const entries: IndexEntry[] = [];
  for (const { path, type, sha, size } of data.tree) {
    if (type === "blob" && (path === "LICENSE" || isModelFile(path)) && /^[0-9a-f]{40}$/.test(sha)) {
      entries.push([path, size, sha]);
    }
  }
  return entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

export function catalog(entries: IndexEntry[]): Catalog {
  return new Map(entries.map(([file, size, gitBlob]) => [file, { size, gitBlob }]));
}

export async function verifyIndex(entries: IndexEntry[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(entries));
  await verifyFile("index.json", bytes.buffer, { size: bytes.length, sha256: INDEX_SHA256 });
  return entries;
}

export async function cachedIndex(cache: Cache) {
  const saved = await cache.match(INDEX);
  if (!saved) return;
  try {
    return await verifyIndex(await saved.json());
  } catch {
    return;
  }
}

export async function ensureIndex(cache: Cache, mirror: string, signal: AbortSignal) {
  const cached = await cachedIndex(cache);
  return cached || installIndex(cache, mirror, signal);
}

export async function installIndex(cache: Cache, mirror: string, signal: AbortSignal) {
  let entries: IndexEntry[] | undefined;
  if (mirror.trim()) {
    const root = mirrorRoot(mirror, BASE);
    try {
      entries = await verifyIndex(await json(root + "index.json", signal));
    } catch {
      signal.throwIfAborted();
    }
  }
  entries ??= await verifyIndex(await tree(VERSION, signal));
  signal.throwIfAborted();
  await cache.put(INDEX, Response.json(entries));
  return entries;
}
