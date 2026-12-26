export const SPLITTER_FORMATS = {
  txt: "text/plain;charset=utf-8",
  md: "text/markdown;charset=utf-8",
  json: "application/json",
  csv: "text/csv;charset=utf-8",
  tsv: "text/tab-separated-values;charset=utf-8",
} as const;

export type SplitterFormat = keyof typeof SPLITTER_FORMATS;

export function encodeSplitExport(texts: string[], format: SplitterFormat, separator: string): string {
  if (format === "json") return JSON.stringify(texts, null, 2);
  if (format === "txt" || format === "md") return texts.join(separator);

  const delimiter = format === "csv" ? "," : "\t";
  return texts
    .map((value) => (!value || value.includes(delimiter) || /["\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value))
    .join("\r\n");
}
