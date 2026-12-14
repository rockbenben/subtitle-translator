import { test, expect } from "vitest";
import { detectSubtitleFormat, normalizeSrtVariantTimecodes } from "./subtitle";

// Finding O4: `-->` vetoing LRC detection.
// The veto's intent: SRT/VTT cue text carrying [mm:ss] annotations must not be
// stolen by LRC voting. That needs arrow-*timecode lines* as the signal —
// not any `-->` substring, which legitimately occurs in lyric text.
// Voting itself is unchanged (spaced arrow shapes only, as before this fix):
// the broad arrow pattern below is veto-only. Unspaced/exotic arrow shapes
// therefore veto LRC but cast no srt/vtt vote, so such files fall through to
// the pre-fix outcome ("error" safe-reject) instead of detecting as an
// unextractable "srt".

test("LRC with --> in lyric text is still lrc", () => {
  expect(detectSubtitleFormat(["[00:01.00]Sing --> along", "[00:02.00]Next line"])).toBe("lrc");
});

test("LRC lyric arrows of every shape (glued, trailing, mid-line range) are still lrc", () => {
  expect(
    detectSubtitleFormat([
      "[00:01.00]a-->b",
      "[00:02.00]wait -->",
      "[00:03.00]from 00:30 --> 01:00 we sing",
      "[00:04.00]plain line",
    ]),
  ).toBe("lrc");
});

test("SRT with [mm:ss] annotations in cue text and standard timecodes is srt, not lrc", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:00:01,000 --> 00:00:03,000",
      "[00:01.00] lyric annotation",
      "",
      "2",
      "00:00:04,000 --> 00:00:06,000",
      "[00:04.00] second annotation",
    ]),
  ).toBe("srt");
});

test("SRT with no-space arrows and [mm:ss] annotations is error (vetoed from lrc, no vote), not srt/lrc", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:00:01,000-->00:00:03,000",
      "[00:01.00] lyric annotation",
      "",
      "2",
      "00:00:04,000-->00:00:06,000",
      "[00:04.00] second annotation",
    ]),
  ).toBe("error");
});

test("dot-separator timecodes with no-space arrows and annotations are error (vetoed from lrc, no vote)", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:00:01.000-->00:00:03.000",
      "[00:01.00] lyric annotation",
      "",
      "2",
      "00:00:04.000-->00:00:06.000",
      "[00:04.00] second annotation",
    ]),
  ).toBe("error");
});

test("bare-seconds arrow SRT is srt", () => {
  expect(
    detectSubtitleFormat(["1", "0.00 --> 29.98", "Hello", "", "2", "30.00 --> 59.98", "World"]),
  ).toBe("srt");
});

test("MM:SS (no-milliseconds) arrow SRT is srt", () => {
  expect(
    detectSubtitleFormat(["1", "00:30 --> 01:00", "Hello", "", "2", "01:31 --> 02:00", "World"]),
  ).toBe("srt");
});

test("bare-seconds no-space arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "0.00-->29.98",
      "[00:01.00] lyric annotation",
      "",
      "2",
      "30.00-->59.98",
      "[00:30.00] second annotation",
    ]),
  ).toBe("error");
});

test("MM:SS no-space arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:30-->01:00",
      "[00:30.00] lyric annotation",
      "",
      "2",
      "01:31-->02:00",
      "[01:31.00] second annotation",
    ]),
  ).toBe("error");
});

test("SBV teaching file with unspaced arrow example lines is sbv, not srt", () => {
  expect(
    detectSubtitleFormat([
      "0:00:01.000,0:00:03.500",
      "00:00:01,000-->00:00:03,000",
      "[00:01.00] annot",
      "",
      "0:00:04.000,0:00:06.000",
      "00:00:04,000-->00:00:06,000",
      "[00:04.00] annot2",
    ]),
  ).toBe("sbv");
});

test("SBV with [mm:ss] annotations is still sbv", () => {
  expect(
    detectSubtitleFormat([
      "0:00:01.000,0:00:03.500",
      "[00:01.00] annotation",
      "",
      "0:00:04.000,0:00:06.000",
      "[00:04.00] second annotation",
    ]),
  ).toBe("sbv");
});

test("4-digit fraction arrows with [mm:ss] annotations are error (vetoed from lrc, safe-reject)", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:00:01,0000 --> 00:00:03,0000",
      "[00:01.00] annot",
      "",
      "2",
      "00:00:04,0000 --> 00:00:06,0000",
      "[00:04.00] annot2",
    ]),
  ).toBe("error");
});

test("1-digit minute arrows with [mm:ss] annotations are error (vetoed from lrc, safe-reject)", () => {
  expect(
    detectSubtitleFormat([
      "0:1.000 --> 0:3.000",
      "[00:01.00] annot",
      "",
      "0:4.000 --> 0:6.000",
      "[00:04.00] annot2",
    ]),
  ).toBe("error");
});

test("mixed ms/no-ms arrows with [mm:ss] annotations are error (vetoed from lrc, safe-reject)", () => {
  expect(
    detectSubtitleFormat([
      "00:01.000-->00:03",
      "[00:01.00] annot",
      "",
      "00:04.000-->00:06",
      "[00:04.00] annot2",
    ]),
  ).toBe("error");
});

test("comma-decimal bare-seconds arrows with [mm:ss] annotations are error (vetoed from lrc, safe-reject)", () => {
  expect(
    detectSubtitleFormat([
      "0,00 --> 29,98",
      "[00:01.00] annot",
      "",
      "30,00 --> 59,98",
      "[00:30.00] annot2",
    ]),
  ).toBe("error");
});

test("one-sided spacing arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(
    detectSubtitleFormat([
      "1",
      "00:00:01,000 -->00:00:03,000",
      "[00:01.00] annot",
      "",
      "2",
      "00:00:04,000--> 00:00:06,000",
      "[00:04.00] annot2",
    ]),
  ).toBe("error");
});

test("headerless dot unspaced arrows with cue settings and annotations are error (vetoed from lrc, no vote)", () => {
  expect(
    detectSubtitleFormat([
      "00:00:01.000-->00:00:03.000 align:start position:0%",
      "[00:01.00] annot",
      "",
      "00:00:04.000-->00:00:06.000 align:start position:0%",
      "[00:04.00] annot2",
    ]),
  ).toBe("error");
});

test("ASS whose Dialogue text contains arrow timecodes is still ass", () => {
  expect(
    detectSubtitleFormat([
      "[Script Info]",
      "Title: Test",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,00:00:01,000 --> 00:00:03,000 example",
      "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,00:00:04,000-->00:00:06,000 example",
    ]),
  ).toBe("ass");
});

test("normalizeSrtVariantTimecodes leaves unspaced variant lines unchanged and rewrites spaced ones", () => {
  const unspaced = ["0.00-->29.98", "00:30-->01:00", "00:00:01,000-->00:00:03,000"];
  expect(normalizeSrtVariantTimecodes(unspaced, "srt")).toEqual(unspaced);
  expect(normalizeSrtVariantTimecodes(["0.00 --> 29.98", "00:30 --> 01:00"], "srt")).toEqual([
    "00:00:00,000 --> 00:00:29,980",
    "00:00:30,000 --> 00:01:00,000",
  ]);
});

test("plain LRC is lrc", () => {
  expect(detectSubtitleFormat(["[ti:Song]", "[00:01.00]Hello", "[00:02.00]World"])).toBe("lrc");
});

test("plain SBV is sbv", () => {
  expect(
    detectSubtitleFormat(["0:00:01.000,0:00:03.500", "Hello", "", "0:00:04.000,0:00:06.000", "World"]),
  ).toBe("sbv");
});

test("VTT with WEBVTT header is vtt", () => {
  expect(detectSubtitleFormat(["WEBVTT", "", "00:00:01.000 --> 00:00:03.000", "Hello"])).toBe("vtt");
});

test("plain ASS is ass", () => {
  expect(
    detectSubtitleFormat([
      "[Script Info]",
      "Title: Test",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello",
      "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,World",
    ]),
  ).toBe("ass");
});

test("plain standard SRT is srt and plain text is error", () => {
  expect(detectSubtitleFormat(["1", "00:00:01,000 --> 00:00:03,000", "Hello"])).toBe("srt");
  expect(detectSubtitleFormat(["Hello", "World"])).toBe("error");
});

// F1 (Role B): arrow shapes the pre-fix includes("-->") veto safe-rejected but
// the narrowed veto let through to "lrc". Each fixture carries [mm:ss]
// annotations so the pre-fix code detects "lrc"; the veto (only) must reject
// them to "error" because these shapes cast no srt/vtt vote.
const annotatedArrowFile = (arrow1: string, arrow2: string) => [arrow1, "[00:01.00] annot", "", arrow2, "[00:04.00] annot2"];

test("semicolon drop-frame arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(detectSubtitleFormat(annotatedArrowFile("00:00:01;000 --> 00:00:03;000", "00:00:04;000 --> 00:00:06;000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("00:00:01;00 --> 00:00:03;00", "00:00:04;00 --> 00:00:06;00"))).toBe("error");
});

test("unicode-space arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  // NBSP on both sides of the arrow.
  expect(
    detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u00A0-->\u00A000:00:03,000", "00:00:04,000\u00A0-->\u00A000:00:06,000")),
  ).toBe("error");
  // NBSP on the left only, then on the right only.
  expect(detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u00A0--> 00:00:03,000", "00:00:04,000\u00A0--> 00:00:06,000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("00:00:01,000 -->\u00A000:00:03,000", "00:00:04,000 -->\u00A000:00:06,000"))).toBe("error");
  // Narrow NBSP, ideographic space, thin space, and zero-width space.
  expect(
    detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u202F-->\u202F00:00:03,000", "00:00:04,000\u202F-->\u202F00:00:06,000")),
  ).toBe("error");
  expect(
    detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u3000-->\u300000:00:03,000", "00:00:04,000\u3000-->\u300000:00:06,000")),
  ).toBe("error");
  expect(
    detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u2009-->\u200900:00:03,000", "00:00:04,000\u2009-->\u200900:00:06,000")),
  ).toBe("error");
  expect(
    detectSubtitleFormat(annotatedArrowFile("00:00:01,000\u200B-->\u200B00:00:03,000", "00:00:04,000\u200B-->\u200B00:00:06,000")),
  ).toBe("error");
});

test("same-line index-prefixed arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(detectSubtitleFormat(annotatedArrowFile("1 00:00:01,000 --> 00:00:03,000", "2 00:00:04,000 --> 00:00:06,000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("1. 00:00:01,000 --> 00:00:03,000", "2. 00:00:04,000 --> 00:00:06,000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("1: 00:00:01,000 --> 00:00:03,000", "2: 00:00:04,000 --> 00:00:06,000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("#1 00:00:01,000 --> 00:00:03,000", "#2 00:00:04,000 --> 00:00:06,000"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("cue-1 00:00:01,000 --> 00:00:03,000", "cue-2 00:00:04,000 --> 00:00:06,000"))).toBe(
    "error",
  );
});

test("bracketed-token arrows with [mm:ss] annotations are error (vetoed from lrc, no vote)", () => {
  expect(detectSubtitleFormat(annotatedArrowFile("[00:00:01,000] --> [00:00:03,000]", "[00:00:04,000] --> [00:00:06,000]"))).toBe(
    "error",
  );
  expect(detectSubtitleFormat(annotatedArrowFile("[00:00:01,000 --> 00:00:03,000]", "[00:00:04,000 --> 00:00:06,000]"))).toBe("error");
  expect(detectSubtitleFormat(annotatedArrowFile("<00:00:01.000> --> <00:00:03.000>", "<00:00:04.000> --> <00:00:06.000>"))).toBe("error");
});

test("tagged, mid-line, partial-arrow and date lyric lines are still lrc (no false veto)", () => {
  // Tagged exact-range: the range follows the [mm:ss] tag, not the line start.
  expect(detectSubtitleFormat(["[00:01.00]00:30 --> 01:00", "[00:02.00]next line"])).toBe("lrc");
  // Mid-line range after lyric text, tagged and untagged.
  expect(detectSubtitleFormat(["[00:01.00]Hello", "[00:03.00]from 00:30 --> 01:00 we sing", "[00:02.00]World"])).toBe("lrc");
  expect(detectSubtitleFormat(["[00:01.00]Hello", "from 00:30 --> 01:00 we sing", "[00:02.00]World"])).toBe("lrc");
  // Partial arrows (no numeric end token), tagged and untagged.
  expect(detectSubtitleFormat(["[00:01.00]Hello", "00:30 --> sing", "[00:02.00]World"])).toBe("lrc");
  expect(detectSubtitleFormat(["[00:01.00]00:30 --> sing", "[00:02.00]World"])).toBe("lrc");
  // Dates are not timecode tokens, tagged and untagged.
  expect(detectSubtitleFormat(["[00:01.00]Hello", "2024-01-01 --> 2025-01-01 we stood", "[00:02.00]World"])).toBe("lrc");
  expect(detectSubtitleFormat(["[00:01.00]2024-01-01 --> 2025-01-01 we stood", "[00:02.00]World"])).toBe("lrc");
});
