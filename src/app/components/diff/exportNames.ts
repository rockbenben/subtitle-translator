import { splitFileName } from "../../utils/fileUtils";
import type { DiffViewMode } from "./DiffPane";

const viewSuffix: Record<DiffViewMode, string> = {
  split: "side-by-side",
  unified: "inline",
  redline: "redline",
};

function portableStem(fileName?: string | null): string {
  if (!fileName) return "";
  const { nameWithoutExt } = splitFileName(fileName.trim());
  const stem = Array.from(nameWithoutExt, ch => ch.charCodeAt(0) < 32 ? "_" : ch).join("")
    .replace(/[<>:"/\\|?*]/g, "_").replace(/^[. ]+$|[. ]+$/g, "").trim();
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? "_" + stem : stem;
}

export function getDiffExportNames(a: string | null | undefined, b: string | null | undefined, view: DiffViewMode) {
  const stem = portableStem(b) || portableStem(a) || "text-diff";
  const report = stem === "text-diff" ? stem : stem + "-diff";
  const printTitle = report + "-" + viewSuffix[view];
  return { html: printTitle + ".html", printTitle, critic: stem + ".critic.md", patch: stem + ".patch" };
}
