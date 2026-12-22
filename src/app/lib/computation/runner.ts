import { textBytes } from "../largeTextPolicy";
import type { Input, Output, TaskName } from "./tasks";
import { WorkerChannel, type JobOptions } from "./workerChannel";

export class TaskRunner extends WorkerChannel {
  constructor() {
    super(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
  }

  run<K extends TaskName>(name: K, input: Input<K>, signal?: AbortSignal, options?: JobOptions): Promise<Output<K>> {
    const size = "file" in input ? input.file.size :
      ("source" in input ? textBytes(input.source) : 0) + ("target" in input && typeof input.target === "string" ? textBytes(input.target) : 0);
    return this.request(name, input, signal, { size, ...options });
  }
}
