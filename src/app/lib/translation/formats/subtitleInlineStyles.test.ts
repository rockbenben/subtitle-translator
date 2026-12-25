import { expect, it } from "vitest";
import { ASS_STYLE_PRESETS, assembleSubtitleOutput, detectSubtitleFormat, filterSubLines } from "./subtitle";

const bilingualAss = (source: string, translatedLines: string[]) => {
  const lines = source.split("\n");
  const fileType = detectSubtitleFormat(lines);
  const output = assembleSubtitleOutput({
    lines,
    ...filterSubLines(lines, fileType),
    translatedLines,
    fileType,
    tagMaps: [],
    isBilingual: true,
    isOriginalFirst: true,
    bilingualFormat: "ass",
    assNativeRebuild: false,
    assStyle: ASS_STYLE_PRESETS.default,
    sourceLanguage: "en",
    exportLang: "es",
    assAutoWrap: true,
  });
  return output
    .split("\n")
    .filter((line) => line.startsWith("Dialogue:"))
    .map((line) => line.split(",").slice(9).join(","));
};

it("turns SRT italic, bold and colour tags into ASS overrides", () => {
  const source = '1\n00:00:01,000 --> 00:00:03,000\n<i>Where is he?</i>\n- <font color="#ffcc00">In the</font> <b>house</b>.\n';
  expect(bilingualAss(source, ["<i>¿Dónde está?</i>", '- <font color="#ffcc00">En la</font> <b>casa</b>.'])).toEqual([
    "{\\i1}¿Dónde está?{\\i0}\\N- {\\c&H00ccff&}En la{\\c} {\\b1}casa{\\b0}.",
    "{\\i1}Where is he?{\\i0}\\N- {\\c&H00ccff&}In the{\\c} {\\b1}house{\\b0}.",
  ]);
});

it("turns VTT italic tags into ASS overrides", () => {
  const source = "WEBVTT\n\n00:01.000 --> 00:03.000\n<i>Hello</i>\n";
  expect(bilingualAss(source, ["<i>Hola</i>"])).toEqual(["{\\i1}Hola{\\i0}", "{\\i1}Hello{\\i0}"]);
});

it("reads colour names and drops font tags without a known colour", () => {
  const source = "1\n00:00:01,000 --> 00:00:03,000\n<font color=yellow>One</font> <font face=\"Arial\">two</font>\n";
  expect(bilingualAss(source, ["Uno dos"])[1]).toBe("{\\c&H00ffff&}One{\\c} two{\\c}");
});

it("leaves other angle brackets alone", () => {
  const source = "1\n00:00:01,000 --> 00:00:03,000\nI <3 you <ibus>\n";
  expect(bilingualAss(source, ["Te <3"])).toEqual(["Te <3", "I <3 you <ibus>"]);
});

it("does not count the tags as text when it wraps a line", () => {
  const text = `${"word ".repeat(11)}end`;
  const plain = bilingualAss(`1\n00:00:01,000 --> 00:00:03,000\n${text}\n`, [text]);
  const tagged = bilingualAss(`1\n00:00:01,000 --> 00:00:03,000\n<i>${text}</i>\n`, [`<i>${text}</i>`]);
  expect(tagged).toEqual(plain.map((line) => `{\\i1}${line}{\\i0}`));
});
