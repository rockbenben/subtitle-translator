import { ModelIntegrityError, verifyFile, type ModelFile } from "../../offlineModels";
import { VERSION, WASM_SHA256 } from "./version";

export const CACHE = "tinytranslate-" + VERSION;
export const upstream = (version: string) => "https://raw.githubusercontent.com/dkaraush/tinytranslate/" + version + "/";
export const BASE = upstream(VERSION);
export const ACTIVE = BASE + "active.json";
export const WASM = "web/tinytranslate.wasm";

export function isModelFile(file: string) {
  return file === WASM || /^models\/(?:core|[a-z]{2,3}(?:_in|_out)?)\.ttpack\.gz$/.test(file);
}

export interface Release {
  version: string;
  checkedHead?: string;
  changes: Record<string, { size: number; gitBlob: string }>;
}

const bundled: Release = { version: VERSION, changes: {} };
export let active = bundled;

export function validateRelease(next: Release) {
  if (typeof next.version !== "string" || !/^[0-9a-f]{40}$/.test(next.version)) throw new Error("Invalid TinyTranslate version");
  if (!next.changes || typeof next.changes !== "object" || Array.isArray(next.changes)) {
    throw new Error("Invalid TinyTranslate changes");
  }
  for (const [file, entry] of Object.entries(next.changes)) {
    if (!isModelFile(file) || file === WASM || !entry || typeof entry.gitBlob !== "string" || !Number.isSafeInteger(entry.size) ||
        entry.size <= 0 || entry.size > 128 * 1024 * 1024 || !/^[0-9a-f]{40}$/.test(entry.gitBlob)) {
      throw new Error("Invalid TinyTranslate metadata for " + file);
    }
  }
  return next;
}

export async function activate(cache: Cache, next: Release) {
  await cache.put(ACTIVE, Response.json(next));
  active = next;
}

export async function readRelease(cache: Cache) {
  const response = await cache.match(ACTIVE);
  return response ? validateRelease(await response.json()) : bundled;
}

export async function syncRelease() {
  active = await readRelease(await caches.open(CACHE));
}

export async function withRelease<T>(mode: LockMode, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const run = async () => {
    await syncRelease();
    return operation();
  };
  return navigator.locks ? await navigator.locks.request(CACHE, { signal, mode }, run) : run();
}

export function fileKey(file: string, release = active) {
  if (!isModelFile(file)) throw new Error("Unknown TinyTranslate file " + file);
  const hash = release.changes[file]?.gitBlob;
  return BASE + file + (hash ? "?blob=" + hash : "");
}

export function localMetadata(file: string, response: Response, release = active): ModelFile | undefined {
  const size = Number(response.headers.get("Content-Length"));
  if (file === WASM) return { size, sha256: WASM_SHA256 };
  if (release.changes[file]) return release.changes[file];
  const sha256 = response.headers.get("X-Model-SHA256");
  if (sha256) return { size, sha256 };
  const gitBlob = response.headers.get("X-Git-Blob");
  if (gitBlob) return { size, gitBlob };
}

export interface Translation {
  src: string;
  tgt: string;
  text: string;
  variant: number;
  version?: string;
  release?: Release;
}

export function packs(src: string, tgt: string) {
  if (!/^[a-z]{2,3}$/.test(src) || !/^[a-z]{2,3}$/.test(tgt)) throw new Error("Invalid TinyTranslate language");
  return ["core", src, src + "_in", tgt, tgt + "_out"].map(name => "models/" + name + ".ttpack.gz");
}

export const MODEL_CHANNEL = "translation-tinytranslate-models";

export async function verifyCached(cache: Cache, file: string, bytes: ArrayBuffer, expected: ModelFile, release = active) {
  try {
    return await verifyFile(file, bytes, expected);
  } catch (error) {
    if (error instanceof ModelIntegrityError && await cache.delete(fileKey(file, release)) && typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(MODEL_CHANNEL);
      channel.postMessage(null);
      channel.close();
    }
    throw error;
  }
}

export async function unpack(cache: Cache, file: string, response: Response, release = active) {
  const bytes = await response.arrayBuffer();
  const expected = localMetadata(file, response, release);
  if (!expected) throw new Error("Unverified TinyTranslate file " + file);
  const compressed = await verifyCached(cache, file, bytes, { ...expected, size: expected.size || bytes.byteLength }, release);
  if (file === WASM) return compressed;
  return new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
