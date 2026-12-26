import { encodeSplitExport, type SplitterFormat } from "./outputEncoding";

export type OutputTask =
  | { name: "encode"; texts: string[]; format?: SplitterFormat; separator?: string; type: string }
  | { name: "json"; value: unknown; type: string };

export function prepareOutput(task: OutputTask) {
  const text = task.name === "json" ? JSON.stringify(task.value, null, 2)
    : encodeSplitExport(task.texts, task.format ?? "txt", task.separator ?? "");
  return new Blob([text], { type: task.type });
}
