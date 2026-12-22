import { prepareText } from "@/app/lib/output";
import { downloadFile } from "@/app/utils";
import { checkZipSize, finalizeBatchZip, zipEntriesBytes, type ZipEntry } from "./batchZip";

type ExportOptions = Omit<Parameters<typeof finalizeBatchZip>[0], "entries"> & {
  entries: (ZipEntry & { id: string; label: string })[];
  zip: boolean;
  warnOnZipSize?: boolean;
  mimeType?: string;
};

/** Manual Export All uses the reviewed artifacts, including when the ZIP cannot be saved. */
export async function exportTranslationFiles({ entries, zip, warnOnZipSize, mimeType, ...feedback }: ExportOptions) {
  const { message, t, tTranslation } = feedback;
  const files: (Omit<typeof entries[number], "content"> & { content: string | Blob })[] = [];
  for (const entry of entries) {
    const prepared = prepareText(entry.content, mimeType);
    files.push({ ...entry, content: prepared instanceof Promise ? await prepared : prepared });
  }
  if (zip && files.length > 1 && checkZipSize(zipEntriesBytes(files), warnOnZipSize ? feedback : undefined)) {
    const written = await finalizeBatchZip({ ...feedback, entries: files });
    if (written) return [];
  }
  const saved: string[] = [];
  const failed: typeof files = [];
  for (const entry of files) {
    try {
      const written = await downloadFile(entry.content, entry.name, mimeType);
      saved.push(written.fileName);
    } catch (error) {
      console.error("Export failed:", error);
      failed.push(entry);
    }
  }
  if (!saved.length) {
    message.error(failed.map(({ name }) => t("exportFailed", { fileName: name })).join(" · "), 10);
    return failed.map(({ id }) => id);
  }
  const summary = tTranslation("batchFilesExported", { count: saved.length }) + " · " + saved.join(", ");
  if (failed.length) {
    const warning = tTranslation("partialExportFailed", { items: failed.map(({ label }) => label).join(", ") });
    message.warning(summary + " · " + warning, 10);
  } else {
    message.success(summary, 10);
  }
  return failed.map(({ id }) => id);
}
