import { shouldDecodeInWorker } from "../lib/largeTextPolicy";
import { TaskRunner } from "../lib/computation/runner";
import { runWithLocalFallback } from "../lib/computation/workerChannel";
import { run, type ReadOptions } from "../lib/computation/readFileTask";

export class FileDecodeError extends Error {}

// Import directly in browser code: the utils barrel is also used inside the worker.
// Each read owns its worker: independent batch files must not cancel one another.
export async function readTextFile(file: File, options: ReadOptions & { signal?: AbortSignal } = {}) {
  const { signal, ...settings } = options;
  signal?.throwIfAborted();
  const input = { file, ...settings };
  const readLocally = () => {
    signal?.throwIfAborted();
    return run(input);
  };
  const result = shouldDecodeInWorker(file)
    ? await runWithLocalFallback(new TaskRunner(), reader => reader.run("readFile", input, signal), readLocally)
    : await readLocally();
  signal?.throwIfAborted();
  if (result.text !== undefined) return result.text;
  if (result.stage === "decode") throw new FileDecodeError(result.error);
  throw new Error(result.error);
}
