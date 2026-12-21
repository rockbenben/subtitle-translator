import { assembleSubtitleOutput } from "@/app/lib/translation/formats/subtitle";
import { buildReviewPairs, replaceReviewText, reviewedTimedCues } from "./subtitleCues";

export function mergeSubtitleEdits(before: string, after: string, format: string, draft: Map<number, string>) {
  const pairs = buildReviewPairs(before, format, after, format);
  const byIndex = new Map(pairs.map((pair) => [pair.index, pair]));
  const edits = new Map(draft);
  let conflicts = false;
  for (const [index, text] of draft) {
    const pair = byIndex.get(index);
    if (!pair) {
      conflicts = true;
      continue;
    }
    if (text === pair.trg || text === pair.src) {
      edits.delete(index);
      continue;
    }
    if (pair.src === pair.trg) continue;

    // The editor stores whole cues, but a retry can recover just one line.
    const base = pair.src.split("\n");
    const recovered = pair.trg.split("\n");
    const lines = text.split("\n");
    if (base.length !== recovered.length || base.length !== lines.length) {
      conflicts = true;
      continue;
    }
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] === base[i]) lines[i] = recovered[i];
      else if (base[i] !== recovered[i] && lines[i] !== recovered[i]) conflicts = true;
    }
    const merged = lines.join("\n");
    if (merged === pair.trg) edits.delete(index);
    else edits.set(index, merged);
  }
  return { edits, conflicts };
}

export function renderReviewedSubtitle(input: Parameters<typeof assembleSubtitleOutput>[0], edits: Map<number, string>): string {
  if (!edits.size) return assembleSubtitleOutput(input);
  const { fileType, lines } = input;
  if (!input.isBilingual) return replaceReviewText(assembleSubtitleOutput(input), fileType, edits);

  if (fileType !== "ass" && fileType !== "lrc") {
    return assembleSubtitleOutput({ ...input, reviewedTimedCues: reviewedTimedCues(lines, fileType, edits) });
  }

  // ASS and LRC keep one physical line per record. The ASS editor also
  // restores override tags and hard breaks around the edited dialogue.
  const changed = new Map<number, string>();
  if (fileType === "ass") {
    const pure = assembleSubtitleOutput({ ...input, isBilingual: false });
    const before = pure.split("\n");
    replaceReviewText(pure, fileType, edits).split("\n").forEach((line, i) => {
      if (line === before[i]) return;
      const text = line.split(",").slice(input.assContentStartIndex).join(",");
      changed.set(i, text.replace(/\{[^}]*\}/g, "").trim() ? text : "");
    });
  } else {
    for (const [index, text] of edits) changed.set(index - 1, text.replace(/\r\n?|\n/g, " ").trim());
  }
  const translatedLines = input.translatedLines.slice();
  const softFilledIndices = new Set(input.softFilledIndices);
  const emptiedIndices = new Set(input.emptiedIndices);
  input.contentIndices.forEach((line, slot) => {
    const text = changed.get(line);
    if (text === undefined) return;
    translatedLines[slot] = text;
    softFilledIndices.delete(slot);
    if (text.trim()) emptiedIndices.delete(slot);
    else emptiedIndices.add(slot);
  });
  return assembleSubtitleOutput({ ...input, translatedLines, softFilledIndices, emptiedIndices });
}
