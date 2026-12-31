import { createTinyWorker } from "./createWorker";
import { INDEX } from "./catalog";
import { WorkerChannel } from "../../computation/workerChannel";
import { active, BASE, CACHE, ACTIVE, type Translation } from "./files";
import { deleteLanguage, locked } from "./storage";

export { loadZip } from "../../zipTask";
export { exportModels, importModels } from "./archiveClient";
export { updateModels } from "./updates";
export { VERSION } from "./version";
export { download, modelInventory } from "./storage";

const channel = new WorkerChannel(
  createTinyWorker,
  worker => worker.postMessage({ name: "release" }),
);
let queue = Promise.resolve();

export async function clearModels() {
  channel.releaseIdle();
  await locked(async () => {
    const cache = await caches.open(CACHE);
    for (const { url } of await cache.keys()) {
      if (url.startsWith(BASE) && url !== ACTIVE && url !== INDEX) await cache.delete(url);
    }
  });
}

export async function removeLanguage(code: string) {
  channel.releaseIdle();
  await locked(() => deleteLanguage(code));
}

function request(input?: Translation, signal?: AbortSignal) {
  const result = queue.then(() => channel.request<string>(input ? "translate" : "prepare", input, signal, { exclusive: !!input }));
  queue = result.then(() => {}, () => {});
  return result;
}

export function prepareWorker(signal: AbortSignal) {
  return request(undefined, signal);
}

export function translate(src: string, tgt: string, text: string, signal?: AbortSignal, variant = 0): Promise<string> {
  return request({ src, tgt, text, variant, version: active.version }, signal);
}
