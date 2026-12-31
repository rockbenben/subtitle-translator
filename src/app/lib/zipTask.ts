import { lazyImport } from "./autoReload";
import type { ZipEntry } from "./buildBatchZip";
import { encodeSplitExport, type SplitterFormat } from "./outputEncoding";

export const loadZip = () => lazyImport(() => import("jszip"));

export async function generateZip(entries: readonly ZipEntry<string | Blob>[], format?: SplitterFormat) {
  const JSZip = (await loadZip()).default;
  const zip = new JSZip();
  for (const { name, content } of entries) {
    const data = format && typeof content === "string" ? encodeSplitExport([content], format, "") : content;
    // JSZip chunks strings at 16K UTF-16 code units before encoding. A split
    // surrogate pair otherwise becomes two replacement characters, even with a valid CRC.
    zip.file(name, typeof data === "string" && data.length > 16_384 ? new TextEncoder().encode(data) : data);
  }
  return zip.generateAsync({ type: "blob" });
}
