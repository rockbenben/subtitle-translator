import type { Input, Output, TaskName } from "./tasks";
import { WorkerChannel, type JobOptions } from "./workerChannel";

export class TaskRunner extends WorkerChannel {
  constructor() {
    super(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
  }

  run<K extends TaskName>(name: K, input: Input<K>, signal?: AbortSignal, options?: JobOptions): Promise<Output<K>> {
    const size = input.file.size;
    return this.request(name, input, signal, { size, ...options });
  }
}
