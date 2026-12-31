import { generateZip } from "./zipTask";
import type { SplitterFormat } from "./outputEncoding";
import { runWithLocalFallback, WorkerChannel } from "./computation/workerChannel";
import { shouldExportInWorker, textBytes } from "./largeTextPolicy";

export const AUTO_ZIP_COUNT = 4;
// Cap uncompressed text per part while JSZip also holds the generated blob.
export const ZIP_MAX_ESTIMATED_BYTES = 256 * 1024 * 1024;

export function shouldZip(count: number, preferred: boolean) {
  return count >= AUTO_ZIP_COUNT || (count > 1 && preferred);
}

export function exceedsZipPartLimit(entryCount: number, nextBytes: number, maxBytes: number) {
  return nextBytes > maxBytes || entryCount >= 65534;
}

// JSZip replaces duplicate names. Also avoid collisions on case-insensitive filesystems.
export function reserveZipName(name: string, used: Set<string>) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = name.slice(stem.length);
  for (let i = 1; used.has(name.toLowerCase()); i++) name = `${stem} (${i})${ext}`;
  used.add(name.toLowerCase());
  return name;
}

export interface ZipEntry<Content extends string | Blob = string> {
  name: string;
  content: Content;
  mimeType?: string;
}

function createZipChannel() {
  return new WorkerChannel(() => new Worker(new URL("./zipWorker.ts", import.meta.url), { type: "module" }));
}

export async function buildBatchZip(entries: readonly ZipEntry<string | Blob>[], format?: SplitterFormat) {
  const size = entries.reduce((n, { content }) => n + (typeof content === "string" ? content.length : content.size), 0);
  if (shouldExportInWorker(size, entries.length)) {
    return runWithLocalFallback(createZipChannel(), worker => {
      const files = entries.map(({ name, content }) => ({ name, content }));
      const bytes = files.reduce((n, { content }) => n + (typeof content === "string" ? textBytes(content) : content.size), 0);
      return worker.request<Blob>("zip", [files, format], undefined, { size: bytes });
    }, () => generateZip(entries, format));
  }
  return generateZip(entries, format);
}
