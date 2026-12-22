import { contentBytes } from "@/app/lib/output";
import type { MessageInstance } from "antd/es/message/interface";
import { buildBatchZip, ZIP_MAX_ESTIMATED_BYTES, type ZipEntry } from "@/app/lib/buildBatchZip";
import { describeError, describeExport, downloadFile, splitFileName } from "@/app/utils";

export { buildBatchZip, ZIP_MAX_ESTIMATED_BYTES, type ZipEntry };

export function shouldZip(outputs: number, preferred: boolean) {
  return preferred && outputs > 1;
}

export const zipEntriesBytes = (entries: readonly ZipEntry<string | Blob>[]): number => entries.reduce((sum, entry) => sum + contentBytes(entry.content), 0);

/** 检查预计或实际的未压缩体积。手动导出可静默回退到逐文件下载。 */
export function checkZipSize(bytes: number, feedback?: {
  message: Pick<MessageInstance, "warning">;
  tTranslation: (key: "zipTooLarge", values: { size: number; limit: number }) => string;
}): boolean {
  if (bytes <= ZIP_MAX_ESTIMATED_BYTES) return true;
  if (feedback) {
    const mib = 1024 * 1024;
    feedback.message.warning(feedback.tTranslation("zipTooLarge", {
      size: Math.ceil(bytes / mib), limit: Math.ceil(ZIP_MAX_ESTIMATED_BYTES / mib),
    }), 10);
  }
  return false;
}

export const batchZipFileName = (sourceFileName: string): string =>
  `${splitFileName(sourceFileName).nameWithoutExt}.translations.zip`;

export const finalizeBatchZip = async ({
  entries,
  sourceFileName,
  hasFailures,
  t,
  tTranslation,
  message,
}: {
  entries: readonly ZipEntry<string | Blob>[];
  sourceFileName: string;
  hasFailures: boolean;
  t: (key: string, values?: Record<string, string | number | Date>) => string;
  tTranslation: (key: string, values?: Record<string, string | number | Date>) => string;
  message: MessageInstance;
}): Promise<boolean> => {
  try {
    const zipBlob = await buildBatchZip(entries);
    const written = await downloadFile(zipBlob, batchZipFileName(sourceFileName), "application/zip");
    // 落点照【实际去处】说话：写进导出目录就报目录名 + 让路后的真实文件名，
    // 落进下载栏就报文件名。判据（哪条分支）只在 describeExport 里判一次。
    const text = describeExport(t, written, {
      browser: t("zipExported", { fileName: written.fileName, count: entries.length }),
      folder: tTranslation("zipExportedToFolder", { dir: written.dir ?? "", fileName: written.fileName, count: entries.length }),
    });
    if (hasFailures) message.warning(text, 10);
    else message.success(text, 10);
    return true;
  } catch (error: unknown) {
    message.error(t("zipExportFailed", { error: describeError(error, tTranslation) }), 10);
    return false;
  }
};
