import { fetchFile, mirrorRoot, verifyFile, type ModelFile } from "../../offlineModels";
import { active, BASE, CACHE, fileKey, isModelFile, localMetadata, packs, upstream, WASM, withRelease, type Release } from "./files";
import { cachedIndex, catalog, installIndex, type Catalog } from "./catalog";
import { WASM_SHA256 } from "./version";

export async function locked<T>(operation: () => Promise<T>, signal?: AbortSignal) {
  return withRelease("exclusive", operation, signal);
}

export async function storedFiles(release = active) {
  const cache = await caches.open(CACHE);
  const paths: string[] = [];
  for (const { url } of await cache.keys()) {
    if (!url.startsWith(BASE)) continue;
    const file = url.slice(BASE.length).split("?")[0];
    if (isModelFile(file) && url === fileKey(file, release)) paths.push(file);
  }
  return paths;
}

export function metadata(index: Catalog, file: string, release = active): ModelFile {
  const entry = release.changes[file] ?? index.get(file);
  if (!entry || !isModelFile(file)) throw new Error("Unknown TinyTranslate file " + file);
  return file === WASM ? { size: entry.size, sha256: WASM_SHA256 } : entry;
}

function language(file: string) {
  return /^models\/([a-z]{2,3})(?:_in|_out)?\.ttpack\.gz$/.exec(file)?.[1];
}

export async function deleteLanguage(code: string) {
  const cache = await caches.open(CACHE);
  for (const file of await storedFiles()) {
    if (language(file) === code) await cache.delete(fileKey(file));
  }
}

export async function save(cache: Cache, file: string, bytes: ArrayBuffer, expected: ModelFile, signal?: AbortSignal, release = active) {
  await verifyFile(file, bytes, expected);
  signal?.throwIfAborted();
  await cache.put(fileKey(file, release), new Response(bytes, { headers: {
    "Content-Length": String(expected.size),
    [expected.gitBlob ? "X-Git-Blob" : "X-Model-SHA256"]: expected.gitBlob ?? expected.sha256,
  } }));
}

async function missing(cache: Cache, index: Catalog | undefined, src: string, tgt: string | readonly string[]) {
  const targets = typeof tgt === "string" ? [tgt] : tgt;
  if (!targets.length) return [];
  const result: string[] = [];
  for (const file of new Set([WASM, ...targets.flatMap(code => packs(src, code))])) {
    const response = await cache.match(fileKey(file));
    if (!response) {
      result.push(file);
      continue;
    }
    const expected = index ? metadata(index, file) : localMetadata(file, response);
    if (!expected) {
      result.push(file);
      continue;
    }
    if (response.headers.get(expected.gitBlob ? "X-Git-Blob" : "X-Model-SHA256") !== (expected.gitBlob ?? expected.sha256)) {
      try {
        const bytes = await response.arrayBuffer();
        await save(cache, file, bytes, { ...expected, size: expected.size || bytes.byteLength });
      } catch {
        result.push(file);
      }
    }
  }
  return result;
}

export function modelInventory(src = "", targets: string | readonly string[] = []) {
  return locked(async () => {
    const cache = await caches.open(CACHE);
    const entries = await cachedIndex(cache);
    const index = entries && catalog(entries);
    const files = await missing(cache, index, src, targets);
    const paths = await storedFiles();
    const codes = [...new Set(paths.map(language).filter(code => code !== undefined))].sort();
    let bytes = 0;
    for (const file of paths) {
      const entry = active.changes[file] ?? index?.get(file);
      if (entry) bytes += entry.size;
      else {
        const response = await cache.match(fileKey(file));
        if (response) bytes += Number(response.headers.get("Content-Length")) || (await response.blob()).size;
      }
    }
    const downloadSize = index && files.reduce((sum, file) => sum + metadata(index, file).size, 0);
    return { version: active.version, bytes, codes, files, downloadSize };
  });
}

export async function fetchPacks(paths: string[], release: Release, index: Catalog, signal: AbortSignal,
  onProgress: (done: number, total: number) => void, mirror: string) {
  if (!paths.length) return;
  const root = mirrorRoot(mirror, upstream(release.version));
  const cache = await caches.open(CACHE);
  const total = paths.reduce((sum, file) => sum + metadata(index, file, release).size, 0);
  let done = 0;
  onProgress(done, total);
  for (const file of paths) {
    signal.throwIfAborted();
    const expected = metadata(index, file, release);
    const bytes = await fetchFile(root, file, expected.size, signal, offset => onProgress(done + offset, total));
    await save(cache, file, bytes, expected, signal, release);
    done += expected.size;
  }
}

export function download(src: string, tgt: string | readonly string[], signal: AbortSignal,
  onProgress: (done: number, total: number) => void, mirror = "") {
  return locked(async () => {
    const cache = await caches.open(CACHE);
    let entries = await cachedIndex(cache);
    if (!entries) {
      if (!(await missing(cache, undefined, src, tgt)).length) return;
      entries = await installIndex(cache, mirror, signal);
    }
    const index = catalog(entries);
    const paths = await missing(cache, index, src, tgt);
    await fetchPacks(paths, active, index, signal, onProgress, mirror);
  }, signal);
}
