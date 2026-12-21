import { lazyImport } from "@/app/lib/autoReload";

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

export const buildBatchZip = async (entries: readonly ZipEntry<string | Blob>[]): Promise<Blob> => {
  const JSZip = (await lazyImport(() => import("jszip"))).default;
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.name, entry.content);
  return zip.generateAsync({ type: "blob" });
};
