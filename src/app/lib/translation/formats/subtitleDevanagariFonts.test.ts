import { expect, it } from "vitest";
import { ASS_STYLE_PRESETS, assembleSubtitleOutput, filterSubLines, resolveBilingualFonts, sampleForLang, scriptOf } from "./subtitle";

// Marathi, Bhojpuri, Maithili, Nepali, Konkani and Sanskrit are written in
// Devanagari (see their native labels in languages-data.ts), like Hindi.
// They were missing from LANG_SCRIPT, so they fell back to "latin": paired
// with Chinese, resolveBilingualFonts saw YaHei covering "latin" and
// assigned Microsoft YaHei to the Devanagari line, which has no Devanagari
// glyphs — the exported bilingual ASS rendered as tofu boxes.
it("maps Devanagari-script languages to the devanagari script", () => {
  for (const lang of ["hi", "mr", "bho", "mai", "ne", "gom", "sa"]) {
    expect(scriptOf(lang)).toBe("devanagari");
  }
  expect(scriptOf("en")).toBe("latin");
});

it("does not assign a CJK font to a Devanagari line paired with Chinese", () => {
  expect(resolveBilingualFonts("mr", "zh", "")).toEqual({
    translation: "Microsoft YaHei",
    original: "Nirmala UI",
  });
  expect(resolveBilingualFonts("zh", "ne", "")).toEqual({
    translation: "Nirmala UI",
    original: "Microsoft YaHei",
  });
});

it("previews a Devanagari sample for Devanagari-script languages", () => {
  expect(sampleForLang("mr")).toBe(sampleForLang("hi"));
  expect(sampleForLang("auto", ["नमस्कार, तुम्ही कसे आहात?"])).toBe(sampleForLang("mr"));
});

it("uses Nirmala UI for Marathi subtitles when sourceLanguage is auto", () => {
  const lines = ["1", "00:00:01,000 --> 00:00:03,000", "नमस्कार, तुम्ही कसे आहात?"];
  const { contentLines, contentIndices, assContentStartIndex } = filterSubLines(lines, "srt", false);
  const ass = assembleSubtitleOutput({
    lines,
    contentIndices,
    contentLines,
    translatedLines: ["你好，你怎么样？"],
    fileType: "srt",
    assContentStartIndex,
    tagMaps: [],
    isBilingual: true,
    isOriginalFirst: false,
    bilingualFormat: "ass",
    assNativeRebuild: false,
    assStyle: ASS_STYLE_PRESETS.default,
    sourceLanguage: "auto",
    exportLang: "zh",
  });
  expect(ass).toContain("Style: Default,Microsoft YaHei,");
  expect(ass).toContain("Style: Secondary,Nirmala UI,");
});
