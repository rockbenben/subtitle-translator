import { detectSubtitleFormat, filterSubLines, normalizeSrtVariantTimecodes } from "@/app/lib/translation/formats/subtitle";
import { splitTextIntoLines } from "@/app/utils/textUtils";

export function run({ source }: { source: string }) {
  const lines = splitTextIntoLines(source);
  const type = detectSubtitleFormat(lines);
  if (!type || type === "error") return null;
  const { contentLines } = filterSubLines(normalizeSrtVariantTimecodes(lines, type), type);
  return contentLines.join("\n").trim();
}
