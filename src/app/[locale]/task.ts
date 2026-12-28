import { detectSubtitleFormat } from "@/app/lib/translation/formats/subtitleDetection";
import { splitTextIntoLines } from "@/app/utils/textUtils";
import { inspectSubtitleSource } from "./subtitleCues";

export function run({ source }: { source: string }) {
  const sourceFileType = source.trim() ? detectSubtitleFormat(splitTextIntoLines(source)) : null;
  const sourceInspection = sourceFileType && sourceFileType !== "error" ? inspectSubtitleSource(source, sourceFileType) : null;
  return { sourceFileType, sourceInspection };
}
