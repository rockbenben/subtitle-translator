import { active, CACHE, fileKey, packs, readRelease, unpack, validateRelease, WASM, type Translation } from "./files";

// C ABI from dkaraush/tinytranslate's src/ffi.rs and web/wasm/src/lib.rs.
interface TinyModule extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  tinytranslate_alloc(size: number): number;
  tinytranslate_dealloc(ptr: number, size: number): void;
  tinytranslate_core_load(ptr: number, size: number, err: number, errLen: number): number;
  tinytranslate_load(core: number, ...args: number[]): number;
  tinytranslate_free(pair: number): void;
  tinytranslate_translate(pair: number, ptr: number, size: number, html: number, beam: number, control: number, outLen: number): number;
  tinytranslate_string_free(ptr: number): void;
}

let release = active;

async function read(cache: Cache, file: string) {
  const response = await cache.match(fileKey(file, release));
  if (!response) throw new Error("Missing TinyTranslate file " + file);
  return unpack(cache, file, response, release);
}

async function loadRuntime(cache: Cache, coreFile: string) {
  const { instance } = await WebAssembly.instantiate(await read(cache, WASM));
  const wasm = instance.exports as TinyModule;
  function copy(bytes: Uint8Array) {
    const ptr = wasm.tinytranslate_alloc(bytes.length);
    if (!ptr) throw new Error("TinyTranslate allocation failed");
    new Uint8Array(wasm.memory.buffer).set(bytes, ptr);
    return [ptr, bytes.length] as const;
  }

  const coreBytes = copy(new Uint8Array(await read(cache, coreFile)));
  const core = wasm.tinytranslate_core_load(...coreBytes, 0, 0);
  wasm.tinytranslate_dealloc(...coreBytes);
  if (!core) throw new Error("Invalid TinyTranslate core");

  return { wasm, core, copy };
}

type Runtime = Awaited<ReturnType<typeof loadRuntime>> & {
  active?: { src: string; tgt: string; pair: number };
};
let runtime: Runtime | undefined;

async function translate({ src, tgt, text, variant, version = active.version, release: candidate }: Translation) {
  if (!text) return "";
  if (release.version !== version) {
    runtime = undefined;
    release = candidate ? validateRelease(candidate) : await readRelease(await caches.open(CACHE));
    if (release.version !== version) throw new Error("TinyTranslate version changed");
  }
  if (runtime?.active?.src !== src || runtime.active.tgt !== tgt) {
    const cache = await caches.open(CACHE);
    const [coreFile, ...languages] = packs(src, tgt);
    runtime ??= await loadRuntime(cache, coreFile);
    const { wasm, core, copy, active } = runtime;
    if (active) wasm.tinytranslate_free(active.pair);
    runtime.active = undefined;
    const buffers: ReturnType<typeof copy>[] = [];
    try {
      for (const file of languages) buffers.push(copy(new Uint8Array(await read(cache, file))));
      const pair = wasm.tinytranslate_load(core, ...buffers.flat(), 0, 0);
      if (!pair) throw new Error("Invalid TinyTranslate language pair");
      runtime.active = { src, tgt, pair };
    } finally {
      for (const buffer of buffers) wasm.tinytranslate_dealloc(...buffer);
    }
  }
  const { wasm, active: { pair }, copy } = runtime;
  const input = copy(new TextEncoder().encode(text));
  const result = wasm.tinytranslate_translate(pair, ...input, 1, 4, variant << 7, 0);
  wasm.tinytranslate_dealloc(...input);
  if (!result) throw new Error("TinyTranslate inference failed");
  const memory = new Uint8Array(wasm.memory.buffer);
  const output = new TextDecoder().decode(memory.subarray(result, memory.indexOf(0, result)));
  wasm.tinytranslate_string_free(result);
  return output;
}

self.onmessage = async ({ data }: MessageEvent<{ name: "release" } | { name: "prepare" } | { name: "translate"; input: Translation }>) => {
  if (data.name === "release") {
    runtime = undefined;
    return;
  }
  try {
    self.postMessage({ ok: true, value: data.name === "prepare" ? "" : await translate(data.input) });
  } catch {
    self.postMessage({ ok: false });
  }
};
