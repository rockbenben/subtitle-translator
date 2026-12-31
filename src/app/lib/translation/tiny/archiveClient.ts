import { runWithLocalFallback, WorkerChannel } from "../../computation/workerChannel";
import { CACHE } from "./files";
import { installRelease } from "./updates";
import { locked } from "./storage";
import * as models from "./archive";

export type ModelZipTask =
  | { name: "exportModels"; input: { mirror: string } }
  | { name: "importModels"; input: { archive: File } };

async function run<T>({ name, input }: ModelZipTask, signal: AbortSignal, local: () => Promise<T>) {
  return runWithLocalFallback(
    new WorkerChannel(() => new Worker(new URL("./archiveWorker.ts", import.meta.url), { type: "module" })),
    worker => worker.request<T>(name, input, signal, { exclusive: true, timeoutMs: 10 * 60_000 }),
    local,
  );
}

export function exportModels(signal: AbortSignal, mirror = "") {
  return locked(() => run({ name: "exportModels", input: { mirror } }, signal,
    () => models.exportModels(signal, mirror)), signal);
}

export function importModels(archive: File, signal: AbortSignal) {
  return locked(async () => {
    const cache = await caches.open(CACHE);
    await installRelease(cache, signal, () => run({ name: "importModels", input: { archive } }, signal,
      () => models.importModels(archive, signal)));
  }, signal);
}
