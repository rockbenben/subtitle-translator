import { loadZip } from "../../zipTask";
import { ModelIntegrityError, readEntry, verifyFile, type ModelFile } from "../../offlineModels";
import { active, CACHE, fileKey, isModelFile, validateRelease, verifyCached } from "./files";
import { cachedIndex, catalog, ensureIndex, INDEX, verifyIndex } from "./catalog";
import { metadata, save, storedFiles } from "./storage";
import { VERSION } from "./version";
import license from "./license.json";

export { syncRelease } from "./files";

export async function exportModels(signal: AbortSignal, mirror: string) {
  const cache = await caches.open(CACHE);
  const { default: JSZip } = await loadZip();
  const zip = new JSZip();
  zip.file("LICENSE", license);
  const entries = navigator.onLine === false ? await cachedIndex(cache) : await ensureIndex(cache, mirror, signal);
  if (!entries) throw new Error("Missing TinyTranslate index");
  const index = catalog(entries);
  zip.file("index.json", JSON.stringify(entries));
  zip.file("release.json", JSON.stringify({ baseVersion: VERSION, version: active.version, changes: active.changes }));
  for (const file of await storedFiles()) {
    signal.throwIfAborted();
    const response = await cache.match(fileKey(file));
    if (!response) throw new Error("Missing " + file);
    const expected = metadata(index, file);
    zip.file(file, await verifyCached(cache, file, await response.arrayBuffer(), expected));
  }
  return new Promise<Blob>((resolve, reject) => {
    const chunks: BlobPart[] = [];
    const stream = zip.generateInternalStream({ type: "uint8array", streamFiles: true });
    stream.on("data", chunk => {
      if (signal.aborted) {
        stream.pause();
        reject(signal.reason);
      } else chunks.push(chunk as Uint8Array<ArrayBuffer>);
    }).on("error", reject).on("end", () => resolve(new Blob(chunks, { type: "application/zip" }))).resume();
  });
}

async function matchesCachedFile(file: string, response: Response | undefined, expected: ModelFile) {
  if (!response || Number(response.headers.get("Content-Length")) !== expected.size ||
      response.headers.get("X-Git-Blob") !== (expected.gitBlob ?? null) ||
      response.headers.get("X-Model-SHA256") !== (expected.sha256 ?? null)) {
    return false;
  }
  const bytes = await response.arrayBuffer().catch(() => null);
  if (!bytes) return false;
  try {
    await verifyFile(file, bytes, expected);
    return true;
  } catch (error) {
    if (error instanceof ModelIntegrityError) return false;
    throw error;
  }
}

export async function importModels(archive: File, signal: AbortSignal) {
  if (archive.size > 2 ** 31) throw new Error("Oversized archive");
  const { default: JSZip } = await loadZip();
  const zip = await JSZip.loadAsync(await archive.arrayBuffer());
  const files = Object.values(zip.files).filter(entry => !entry.dir);
  const entries = files.filter(entry => !["LICENSE", "index.json", "release.json"].includes(entry.name));
  if (!entries.length || files.some(entry => entry.unsafeOriginalName !== entry.name) ||
      entries.some(entry => !isModelFile(entry.name))) {
    throw new Error("Invalid TinyTranslate archive");
  }
  async function readJson(name: string) {
    const entry = zip.file(name);
    if (!entry) throw new Error("Missing TinyTranslate " + name);
    return JSON.parse(new TextDecoder().decode(await readEntry(entry, 128 * 1024, signal, false)));
  }

  const base = await verifyIndex(await readJson("index.json"));
  const index = catalog(base);
  const { baseVersion, version, changes } = await readJson("release.json");
  const next = validateRelease({ version, changes });
  if (baseVersion !== VERSION || (version === VERSION && Object.keys(changes).length)) {
    throw new Error("TinyTranslate ZIP version mismatch");
  }
  for (const [file, { size, gitBlob }] of Object.entries(next.changes)) {
    if (!index.has(file) || index.get(file)?.gitBlob === gitBlob) throw new Error("Invalid TinyTranslate change " + file);
    next.changes[file] = { size, gitBlob };
  }
  const installed = await storedFiles();
  const conflicts = (file: string) => fileKey(file, next) !== fileKey(file) ||
    next.changes[file]?.size !== active.changes[file]?.size;
  if (installed.some(conflicts) || (version === active.version &&
      [...Object.keys(active.changes), ...Object.keys(next.changes)].some(conflicts))) {
    throw new Error("TinyTranslate ZIP version mismatch");
  }

  const cache = await caches.open(CACHE);
  for (const entry of entries) {
    signal.throwIfAborted();
    const expected = metadata(index, entry.name, next);
    const bytes = await readEntry(entry, expected.size, signal);
    const cached = await cache.match(fileKey(entry.name, next));
    if (await matchesCachedFile(entry.name, cached, expected)) await verifyFile(entry.name, bytes, expected);
    else await save(cache, entry.name, bytes, expected, signal, next);
  }
  signal.throwIfAborted();
  if (!await cachedIndex(cache)) await cache.put(INDEX, Response.json(base));
  return { next, files: entries.map(entry => entry.name) };
}
