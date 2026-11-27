import { computeDiff, type DiffOptions, type DiffResult } from "./diffEngine";
import type { DiffWorkerRequest, DiffWorkerResponse } from "./diffWorker";

const MAIN_THREAD_FALLBACK_TIMEOUT_MS = 600;

interface PendingRequest {
  resolve: (result: DiffResult) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
  fallback: () => void;
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Aborted", "AbortError");
  }
  return Object.assign(new Error("Aborted"), { name: "AbortError" });
}

function resetWorkerOnAbort(error: unknown) {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  const active = [...pendingRequests.values()];
  pendingRequests.clear();
  for (const item of active) {
    item.cleanup();
    item.reject(error);
  }
}

function fallbackWorker() {
  workerDisabled = true;
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  const active = [...pendingRequests.values()];
  pendingRequests.clear();
  for (const item of active) {
    item.cleanup();
    item.fallback();
  }
}

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL("./diffWorker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<DiffWorkerResponse>) => {
      const pending = pendingRequests.get(event.data.id);
      if (!pending) return;
      pendingRequests.delete(event.data.id);
      pending.cleanup();
      pending.resolve(event.data.result);
    });
    worker.addEventListener("error", fallbackWorker);
    worker.addEventListener("messageerror", fallbackWorker);
    sharedWorker = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function computeDiffDeferred(a: string, b: string, opts: DiffOptions, signal?: AbortSignal, force = false): Promise<DiffResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      resolve(computeDiff(a, b, { ...opts, timeoutMs: opts.timeoutMs ?? MAIN_THREAD_FALLBACK_TIMEOUT_MS }, force));
    }, 0);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Compute a diff asynchronously in a dedicated Web Worker when available,
 * falling back to a post-paint deferred main-thread run on worker failure or
 * when Workers are unavailable.
 */
export function computeDiffAsync(a: string, b: string, opts: DiffOptions, signal?: AbortSignal, force = false): Promise<DiffResult> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const worker = getWorker();
  if (!worker) {
    return computeDiffDeferred(a, b, opts, signal, force);
  }

  return new Promise<DiffResult>((resolve, reject) => {
    const id = nextRequestId++;
    const onAbort = () => {
      if (!pendingRequests.delete(id)) return;
      // Terminate the running worker immediately so superseded heavy diffs stop burning CPU.
      resetWorkerOnAbort(createAbortError());
      reject(createAbortError());
    };

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const fallback = () => {
      void computeDiffDeferred(a, b, opts, signal, force).then(resolve, reject);
    };

    pendingRequests.set(id, { resolve, reject, cleanup, fallback });
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const payload: DiffWorkerRequest = { id, a, b, opts, force };
      worker.postMessage(payload);
    } catch {
      pendingRequests.delete(id);
      cleanup();
      workerDisabled = true;
      sharedWorker?.terminate();
      sharedWorker = null;
      fallback();
    }
  });
}
