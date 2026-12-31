import { WORKER_LIMITS } from "../largeTextPolicy";

interface Job {
  slots: number;
  start: (release: () => void) => void;
}

// FIFO across workbenches on this page. Queue the request before creating a
// worker or cloning its payload. Heavy jobs reserve both slots to bound peaks.
const queue = new Set<Job>();
let available = WORKER_LIMITS.parallel;
let draining = false;
function drain() {
  if (draining) return;
  draining = true;
  try {
    for (const job of queue) {
      if (job.slots > available) break;
      queue.delete(job);
      available -= job.slots;
      job.start(() => {
        available += job.slots;
        drain();
      });
    }
  } finally {
    draining = false;
  }
}

export type JobOptions = { size?: number; exclusive?: boolean; regex?: boolean; timeoutMs?: number; scanMs?: number };

export class WorkerUnavailableError extends Error {}

export async function runWithLocalFallback<C extends WorkerChannel, T, U>(
  channel: C, run: (channel: C) => Promise<T>, local: () => U,
) {
  if (typeof Worker === "undefined") return local();
  try {
    return await run(channel);
  } catch (error) {
    if (!(error instanceof WorkerUnavailableError)) throw error;
    return local();
  } finally {
    channel.dispose();
  }
}

export class WorkerChannel {
  constructor(private createWorker: () => Worker, private onIdle?: (worker: Worker) => void) {}

  private worker?: Worker;
  private cancel?: () => void;
  private idle?: ReturnType<typeof setTimeout>;

  private close() {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = undefined;
  }

  releaseIdle() {
    clearTimeout(this.idle);
    if (this.cancel) return;
    if (!this.onIdle) this.close();
    else if (this.worker) this.onIdle(this.worker);
  }

  dispose() {
    this.cancel?.();
    this.close();
  }

  request<T>(name: string, input: unknown, signal?: AbortSignal, options: JobOptions = {}): Promise<T> {
    const { size = 0, regex = false, timeoutMs = WORKER_LIMITS.timeoutMs } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      this.cancel?.();
      const heavy = size >= WORKER_LIMITS.exclusiveBytes;
      let timer: ReturnType<typeof setTimeout>;
      let release: (() => void) | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (this.worker) this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
        this.cancel = undefined;
        queue.delete(job);
      };
      const fail = (reason: unknown) => {
        if (this.cancel !== abort) return;
        cleanup();
        this.close();
        reject(reason);
        if (release) release();
        else drain();
      };
      const abort = () => fail(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      const unavailable = () => fail(new WorkerUnavailableError("Background worker unavailable"));
      const timeout = () => fail(new DOMException("Background computation timed out", "TimeoutError"));
      const job: Job = {
        slots: heavy || options.exclusive ? WORKER_LIMITS.parallel : 1,
        start: (done) => {
          release = done;
          clearTimeout(this.idle);
          try {
            const worker = this.worker ??= this.createWorker();
            timer = setTimeout(timeout, timeoutMs);
            worker.onerror = unavailable;
            worker.onmessageerror = () => fail(new Error("Unreadable worker result"));
            worker.onmessage = ({ data }) => {
              if (this.cancel !== abort) return;
              if (regex && data?.started) {
                clearTimeout(timer);
                // User patterns run until completion or cancellation. Only auxiliary
                // scans (syntax highlighting) opt into a separate execution deadline.
                if (options.scanMs !== undefined) timer = setTimeout(timeout, options.scanMs);
                return;
              }
              if (data?.unavailable) return unavailable();
              if (!data?.ok) return fail(new Error(typeof data?.error === "string" ? data.error : "Background computation failed"));
              cleanup();
              if (heavy) this.close();
              else this.idle = setTimeout(() => this.releaseIdle(), WORKER_LIMITS.idleMs);
              resolve(data.value);
              done();
            };
            worker.postMessage(regex ? { name, input, regex } : { name, input });
          } catch (e) {
            if (e instanceof DOMException && (e.name === "AbortError" || e.name === "TimeoutError")) fail(e);
            else unavailable();
          }
        },
      };
      this.cancel = abort;
      signal?.addEventListener("abort", abort, { once: true });
      queue.add(job);
      drain();
    });
  }
}
