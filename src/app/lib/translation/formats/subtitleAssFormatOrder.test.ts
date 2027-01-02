import { expect, it } from "vitest";
import { ASS_STYLE_PRESETS, buildNativeAssRebuild, filterSubLines } from "./subtitle";
import { parseCues, replaceCueText } from "../../../[locale]/subtitleCues";

// The ASS [Events] Format line defines the field order of Dialogue lines;
// Text must be last, but Start/End need not be fields 1 and 2. The Text
// column was already read from Format, while Start/End were hard-coded to
// parts[1]/parts[2] — so a reordered file exported bilingual ASS with the
// style name as its start time, and the review panel dropped every cue.
const REORDERED = [
  "[Script Info]",
  "Title: test",
  "",
  "[Events]",
  "Format: Layer, Style, Start, End, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,Default,0:00:01.00,0:00:03.50,,0000,0000,0000,,Hello, world",
];

it("reads Start/End from the [Events] Format order in the bilingual rebuild", () => {
  const { contentIndices } = filterSubLines(REORDERED, "ass");
  const out = buildNativeAssRebuild(
    REORDERED,
    contentIndices,
    ["你好，世界"],
    new Set(),
    ASS_STYLE_PRESETS.default,
    "en",
    "zh",
    false,
  );
  expect(out).toContain("Dialogue: 0,0:00:01.00,0:00:03.50,Default,");
  expect(out).toContain("Dialogue: 0,0:00:01.00,0:00:03.50,Secondary,");
});

it("parses and rewrites cues whose Format order moves Start/End", () => {
  const text = REORDERED.join("\n");
  expect(parseCues(text, "ass")).toEqual([
    { index: 1, startMs: 1000, endMs: 3500, text: "Hello, world" },
  ]);
  expect(replaceCueText(text, "ass", new Map([[1, "Edited"]]))).toContain(
    "Dialogue: 0,Default,0:00:01.00,0:00:03.50,,0000,0000,0000,,Edited",
  );
});

it.each([
  ["Start, End", "0:00:01.00,0:00:03.50"],
  ["End, Start", "0:00:03.50,0:00:01.00"],
])("handles indented Dialogue with %s first", (fields, times) => {
  const prefix = `\t  Dialogue: ${times},0,Default,,0000,0000,0000,,`;
  const lines = [
    "[Events]",
    `Format: ${fields}, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text`,
    prefix + "Hello, world",
    prefix.trimStart() + "Next",
  ];
  const text = lines.join("\n");
  expect(parseCues(text, "ass")).toEqual([
    { index: 1, startMs: 1000, endMs: 3500, text: "Hello, world" },
    { index: 2, startMs: 1000, endMs: 3500, text: "Next" },
  ]);
  expect(replaceCueText(text, "ass", new Map([[1, "Edited"]]))).toBe(text.replace("Hello, world", "Edited"));
  const { contentIndices, contentLines } = filterSubLines(lines, "ass");
  const out = buildNativeAssRebuild(lines, contentIndices, ["你好", "下一句"], new Set(), ASS_STYLE_PRESETS.default, "en", "zh", false, contentLines);
  expect(out.match(/^Dialogue: 0,0:00:01\.00,0:00:03\.50,/gm)).toHaveLength(4);
});
