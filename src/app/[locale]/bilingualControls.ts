import type { BilingualFormat } from "@/app/lib/translation/formats/subtitle";

export type DetectedSubtitleFormat = "ass" | "vtt" | "srt" | "lrc" | "sbv" | "error";

/** Map a subtitle filename extension to its internal pipeline format (`ssa` → `ass`). */
export function detectFormatFromFileName(fileName: string): Exclude<DetectedSubtitleFormat, "error"> | null {
  const ext = fileName.split(".").pop()?.toLowerCase();
  if (ext === "ass" || ext === "vtt" || ext === "srt" || ext === "lrc" || ext === "sbv") return ext;
  // SSA (v4.00) shares the ASS pipeline.
  if (ext === "ssa") return "ass";
  return null;
}

export interface BilingualControlsVisibility {
  showBilingualFormatChoice: boolean;
  showNativeRebuildChoice: boolean;
  showAssStyle: boolean;
}

/**
 * Derive visibility of bilingual format / ASS style controls from export mode,
 * upload mode, and loaded content.
 *
 * Pre-upload (single with empty text, or batch with 0 files): show ASS/SRT choice
 * and ASS style entry when bilingual mode is active so users can configure style
 * before dropping files. Once files/text exist, narrow accurately; in batch mode,
 * inspect ALL uploaded files so mixed `.ass` + `.srt` batches expose every needed control.
 */
export function deriveBilingualControlsVisibility(params: {
  needsBilingual: boolean;
  bilingualFormat: BilingualFormat;
  assNativeRebuild: boolean;
  uploadMode: "single" | "multiple";
  singleSourceFormat: DetectedSubtitleFormat | null;
  batchFileNames: readonly string[];
}): BilingualControlsVisibility {
  const { needsBilingual, bilingualFormat, assNativeRebuild, uploadMode, singleSourceFormat, batchFileNames } = params;
  if (!needsBilingual) {
    return { showBilingualFormatChoice: false, showNativeRebuildChoice: false, showAssStyle: false };
  }

  if (uploadMode === "single") {
    if (singleSourceFormat === null) {
      return {
        showBilingualFormatChoice: true,
        showNativeRebuildChoice: false,
        showAssStyle: bilingualFormat === "ass",
      };
    }
    const showBilingualFormatChoice = singleSourceFormat === "srt" || singleSourceFormat === "vtt";
    const showNativeRebuildChoice = singleSourceFormat === "ass";
    return {
      showBilingualFormatChoice,
      showNativeRebuildChoice,
      showAssStyle: (showBilingualFormatChoice && bilingualFormat === "ass") || (showNativeRebuildChoice && assNativeRebuild),
    };
  }

  if (batchFileNames.length === 0) {
    return {
      showBilingualFormatChoice: true,
      showNativeRebuildChoice: false,
      showAssStyle: bilingualFormat === "ass",
    };
  }

  const formats = batchFileNames.map(detectFormatFromFileName);
  const showBilingualFormatChoice = formats.some((f) => f === "srt" || f === "vtt");
  const showNativeRebuildChoice = formats.some((f) => f === "ass");
  return {
    showBilingualFormatChoice,
    showNativeRebuildChoice,
    showAssStyle: (showBilingualFormatChoice && bilingualFormat === "ass") || (showNativeRebuildChoice && assNativeRebuild),
  };
}
