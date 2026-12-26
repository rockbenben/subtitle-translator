import { runWithLocalFallback, WorkerChannel } from "./computation/workerChannel";
import { shouldExportInWorker, textBytes } from "./largeTextPolicy";
import { prepareOutput, type OutputTask } from "./outputTasks";

// Downloads are independent. Starting the next one must never cancel a previous save.
export async function runOutput(input: OutputTask) {
  const channel = new WorkerChannel(() => new Worker(new URL("./outputWorker.ts", import.meta.url), { type: "module" }));
  return runWithLocalFallback(channel, worker => {
    const size = input.name === "encode" ? input.texts.reduce((n, text) => n + textBytes(text), 0)
      + Math.max(0, input.texts.length - 1) * textBytes(input.separator ?? "")
      : Number.POSITIVE_INFINITY;
    return worker.request<Blob>(input.name, input, undefined, { size });
  }, () => prepareOutput(input));
}

export function prepareText(content: string | Blob, type = "text/plain;charset=utf-8") {
  if (typeof content !== "string" || typeof Worker === "undefined" || !shouldExportInWorker(content.length)) return content;
  return runOutput({ name: "encode", texts: [content], type }).catch(() => new Blob([content], { type }));
}

export function contentBytes(content: string | Blob) {
  return typeof content === "string" ? new TextEncoder().encode(content).length : content.size;
}
