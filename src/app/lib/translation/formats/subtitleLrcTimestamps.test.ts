import { expect, it } from "vitest";
import { ASS_STYLE_PRESETS, assembleSubtitleOutput, detectSubtitleFormat, filterSubLines } from "./subtitle";

const source = [
  "[1:02.30]first line",
  "[99:59.90]<99:59.90>still here",
  "[100:12.34]<100:12.34>past one hundred minutes",
  "[100:15.00][101:15.00]chorus again",
];

it("detects and extracts LRC lines with one- or three-digit minutes", () => {
  expect(detectSubtitleFormat(source)).toBe("lrc");
  expect(filterSubLines(source, "lrc").contentLines).toEqual([
    "first line",
    "still here",
    "past one hundred minutes",
    "chorus again",
  ]);
});

it("keeps one- and three-digit minute tags when assembling bilingual LRC", () => {
  const lines = ["[1:02.30]first line", "[100:12.34]past one hundred minutes", "[100:15.00][101:15.00]chorus again"];
  const output = assembleSubtitleOutput({
    lines,
    ...filterSubLines(lines, "lrc"),
    translatedLines: ["primera línea", "más de cien minutos", "coro otra vez"],
    fileType: "lrc",
    tagMaps: [],
    isBilingual: true,
    isOriginalFirst: true,
    bilingualFormat: "srt",
    assNativeRebuild: false,
    assStyle: ASS_STYLE_PRESETS.default,
    sourceLanguage: "en",
    exportLang: "es",
  });
  expect(output).toBe(
    "[1:02.30] first line / primera línea\n" +
      "[100:12.34] past one hundred minutes / más de cien minutos\n" +
      "[100:15.00][101:15.00] chorus again / coro otra vez",
  );
});
