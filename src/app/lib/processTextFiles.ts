import type useFileUpload from "@/app/hooks/useFileUpload";
import { describeExport, downloadFile } from "@/app/utils";

export type BatchProgress = { current: number; total: number; fileName: string };
export type BatchReport = { details: string[]; exported: number; failed: number };

type BatchOptions = Pick<ReturnType<typeof useFileUpload>, "fileList" | "readFile"> & {
  processText: (input: string) => string | null | Promise<string | null>;
  isMounted: () => boolean;
  onProgress: (progress: BatchProgress) => void;
  t: (key: string, values?: Record<string, string>) => string;
  processError: string;
};

export async function processTextFiles({ fileList, readFile, processText, isMounted, onProgress, t, processError }: BatchOptions) {
  const report: BatchReport = { details: [], exported: 0, failed: 0 };
  const items = fileList.flatMap(({ localFile, encoding }) => localFile ? [{ file: localFile, encoding }] : []);
  for (const [index, { file, encoding }] of items.entries()) {
    if (!isMounted()) return;
    onProgress({ current: index + 1, total: items.length, fileName: file.name });
    const input = await new Promise<string | null>((resolve) => readFile(file, resolve, () => resolve(null), encoding));
    if (!isMounted()) return;
    if (input === null) {
      report.failed++;
      report.details.push(file.name + " · " + t("fileReadFailed"));
      continue;
    }
    let output: string | null;
    try {
      output = await processText(input);
    } catch (error) {
      console.error("Text processing failed:", error);
      output = null;
    }
    if (!isMounted()) return;
    if (output === null) {
      report.failed++;
      report.details.push(file.name + " · " + processError);
    } else if (!output) {
      report.details.push(file.name + " · " + t("emptyResult"));
    } else {
      try {
        const saved = await downloadFile(output, file.name);
        const detail = saved.dir ? describeExport(t, saved) : t("browserDownloadRequested", { fileName: saved.fileName });
        report.exported++;
        report.details.push(saved.fileName === file.name ? detail : file.name + " · " + detail);
      } catch (error) {
        console.error("File export failed:", error);
        report.failed++;
        report.details.push(t("exportFailed", { fileName: file.name }));
      }
    }
  }
  if (isMounted()) return report;
}
