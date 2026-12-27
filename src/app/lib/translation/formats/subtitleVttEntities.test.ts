import { expect, it } from "vitest";
import { ASS_STYLE_PRESETS, assembleSubtitleOutput, filterSubLines, type BilingualFormat } from "./subtitle";

const convert = (source: string, translatedLines: string[], fileType: "vtt" | "srt", bilingualFormat: BilingualFormat, isBilingual = true) => {
  const lines = source.split("\n");
  return assembleSubtitleOutput({
    lines,
    ...filterSubLines(lines, fileType),
    translatedLines,
    fileType,
    tagMaps: [],
    isBilingual,
    isOriginalFirst: true,
    bilingualFormat,
    assNativeRebuild: false,
    assStyle: ASS_STYLE_PRESETS.default,
    sourceLanguage: "en",
    exportLang: "es",
    assAutoWrap: true,
  });
};
const dialogue = (ass: string) =>
  ass
    .split("\n")
    .filter((line) => line.startsWith("Dialogue:"))
    .map((line) => line.split(",").slice(9).join(","));

const vtt = (text: string) => `WEBVTT\n\n00:01.000 --> 00:03.000\n${text}\n`;

it("decodes VTT character references in bilingual SRT", () => {
  expect(convert(vtt("Q&amp;A: I &lt;3 you&nbsp;too"), ["P&amp;R: te &lt;3"], "vtt", "srt")).toBe(
    "1\n00:00:01,000 --> 00:00:03,000\nQ&A: I <3 you\u00a0too\nP&R: te <3",
  );
});

it("decodes VTT character references in bilingual ASS after the style tags", () => {
  const source = vtt("<i>AT&amp;T</i> uses &lt;i&gt; and &amp;lt;");
  expect(dialogue(convert(source, ["<i>AT&amp;T</i> usa &lt;i&gt;"], "vtt", "ass"))).toEqual([
    "{\\i1}AT&T{\\i0} usa <i>",
    "{\\i1}AT&T{\\i0} uses <i> and &lt;",
  ]);
});

it("keeps character references in VTT output and in SRT sources", () => {
  expect(convert(vtt("Q&amp;A"), ["P&amp;R"], "vtt", "srt", false)).toContain("P&amp;R");
  const srt = "1\n00:00:01,000 --> 00:00:03,000\nQ&amp;A\n";
  expect(dialogue(convert(srt, ["P&amp;R"], "srt", "ass"))).toEqual(["P&amp;R", "Q&amp;A"]);
});
