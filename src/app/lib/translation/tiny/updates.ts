import { WorkerChannel } from "../../computation/workerChannel";
import { createTinyWorker } from "./createWorker";
import { activate, active, CACHE, fileKey, packs, validateRelease, WASM, type Release } from "./files";
import { fetchPacks, locked, storedFiles } from "./storage";
import { catalog, ensureIndex, github, tree } from "./catalog";

async function latest(signal: AbortSignal, mirror: string) {
  const { sha: version } = await github("/commits/HEAD", signal);
  if (version === active.version || (active.checkedHead && version === active.checkedHead)) return;
  const next = validateRelease({ version, changes: {} });
  const base = await ensureIndex(await caches.open(CACHE), mirror, signal);
  const current = catalog(await tree(version, signal));
  for (const [file, , hash] of base) {
    const entry = current.get(file);
    if (!entry) throw new Error("Missing upstream file " + file);
    if (hash === entry.gitBlob) continue;
    if (file === WASM || file === "LICENSE") throw new Error("TinyTranslate app update required: " + file);
    next.changes[file] = entry;
  }
  return { next: validateRelease(next), index: catalog(base) };
}

async function testInstalledPairs(release: Release, installed: string[], changed: string[], signal: AbortSignal) {
  const local = new Set(installed);
  if (!local.has(WASM) || !changed.length) return;
  const codes = installed.flatMap(file => /^models\/([a-z]{2,3})\.ttpack\.gz$/.exec(file)?.[1] ?? []);
  const pending = new Set(changed);
  const probe = new WorkerChannel(createTinyWorker);
  try {
    for (const src of codes) {
      for (const tgt of codes) {
        if (src === tgt) continue;
        const pair = packs(src, tgt);
        if (!pair.every(file => local.has(file)) || !pair.some(file => pending.has(file))) continue;
        const input = { src, tgt, text: src === "zh" ? "你好" : "Hello", variant: 0, version: release.version, release };
        const result = await probe.request<string>("translate", input, signal, { exclusive: true });
        if (!result.trim() || /[\r\n\uFFFD]/.test(result)) throw new Error("TinyTranslate model test failed");
        for (const file of pair) pending.delete(file);
        if (!pending.size) return;
      }
    }
  } finally {
    probe.dispose();
  }
}

// The caller holds the model lock. Keep rollback outside the ZIP worker so cancellation also cleans up.
export async function installRelease(cache: Cache, signal: AbortSignal,
  stage: () => Promise<{ next: Release; files: string[] }>) {
  const before = new Set((await cache.keys()).map(request => request.url));
  try {
    const { next, files } = await stage();
    signal.throwIfAborted();
    const changed = files.filter(file => fileKey(file, next) !== fileKey(file) ||
      (next.changes[file] && !before.has(fileKey(file, next))));
    if (changed.length) await testInstalledPairs(next, await storedFiles(next), changed, signal);
    signal.throwIfAborted();
    if (next.version !== active.version) await activate(cache, next);
  } catch (error) {
    const added = (await cache.keys()).filter(request => !before.has(request.url));
    await Promise.allSettled(added.map(request => cache.delete(request.url)));
    throw error;
  }
}

export function updateModels(signal: AbortSignal, onProgress: (done: number, total: number) => void, mirror = "") {
  return locked(async () => {
    const update = await latest(signal, mirror);
    if (!update) return false;
    const { next, index } = update;
    const previous = active;
    const candidates = new Set([...Object.keys(previous.changes), ...Object.keys(next.changes)]);
    const changed = [...candidates].filter(file => fileKey(file, next) !== fileKey(file, previous));
    const cache = await caches.open(CACHE);
    if (!changed.length) {
      signal.throwIfAborted();
      await activate(cache, { ...previous, checkedHead: next.version });
      return false;
    }
    const installed = await storedFiles();
    const paths = changed.filter(file => installed.includes(file));
    await installRelease(cache, signal, async () => {
      await fetchPacks(paths, next, index, signal, onProgress, mirror);
      return { next, files: paths };
    });
    await Promise.allSettled(paths.map(file => cache.delete(fileKey(file, previous))));
    return true;
  }, signal);
}
