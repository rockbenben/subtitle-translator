// 带时间轴的 cue 模型 + 译文回写纯函数层(对照校对面板的底层)。
//
// 校对按结构位置配对。空正文仍占一个 cue，两个相同时间码也保留各自的位置。

import { diffChars } from "diff";
import { splitTextIntoLines } from "@/app/utils";
import { ASS_DRAWING_MODE_REGEX, assDialogueField, filterSubLines, LRC_LEADING_TAGS, normalizeSrtVariantTimecodes, VTT_SRT_TIME, SBV_TIME_REGEX, TIME_ARROW_SPLIT } from "@/app/lib/translation/formats/subtitle";

export interface SubtitleCue {
  /** 1-based 展示序号(按出现顺序重排,与源文件 cue 序号无关) */
  index: number;
  startMs: number;
  endMs: number;
  /** 去格式标签后的 cue 文本,多行用 \n 连接 */
  text: string;
  drawing?: boolean;
}

// SRT/VTT/SBV 时间码 → ms。小数部分是【毫秒】(右补零到 3 位):
// ".5" = 500ms,".78" = 780ms,".783" = 783ms。小时可省或超过两位。
const SRT_VTT_TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})$/;
export const parseSrtVttTimeToMs = (tc: string): number | null => {
  const m = tc.trim().match(SRT_VTT_TIME);
  if (!m) return null;
  const [, h, mm, ss, frac] = m;
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  return ((Number(h || "0") * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + ms;
};

// ASS 时间码 H:MM:SS.cc → ms。小数部分是【厘秒】(右补零到 2 位再 ×10):
// ".5" = 500ms,".78" = 780ms —— 与 SRT/VTT 的毫秒语义不同,不能共用。
const ASS_TIME = /^(\d+):(\d{2}):(\d{2})[.,](\d{1,2})$/;
export const parseAssTimeToMs = (tc: string): number | null => {
  const m = tc.trim().match(ASS_TIME);
  if (!m) return null;
  const [, h, mm, ss, cs] = m;
  const ms = Number(cs.padEnd(2, "0").slice(0, 2)) * 10;
  return ((Number(h) * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + ms;
};

const ASS_ALL_TAGS = /\{[^}]*\}/g;
const ASS_NEWLINE = /\\[Nn]/g;

/** 时间行 → [start, end] 原始时间码字符串(剥离 VTT cue settings) */
const splitTimeLine = (timeLine: string, format: string): [string, string] => {
  if (format === "sbv") {
    const [s, e] = timeLine.split(",");
    return [(s ?? "").trim(), (e ?? "").trim()];
  }
  const parts = timeLine.split(TIME_ARROW_SPLIT);
  // VTT end 可带 settings(align:start position:0%)—— 取箭头两侧第一个 token
  const start = (parts[0] ?? "").trim().split(/\s/)[0];
  const end = (parts[1] ?? "").trim().split(/\s/)[0];
  return [start, end];
};

/**
 * srt / vtt / sbv:filterSubLines 提内容行 + 按时间码行号分组。
 * 返回每个 cue 的时间行、内容行【在 lines 里的行号】、内容文本(按插入顺序)。
 * parseTimedCues(解析)与 replaceCueText(回写)共用,保证 cue 顺序/index 一致。
 */
interface TimedGroup {
  timeLine: string;
  timeIndex: number;
  /** 该 cue 的内容行在 lines 数组里的行号 */
  lineIdxs: number[];
  texts: string[];
}
const groupTimedCues = (lines: string[], format: string): TimedGroup[] => {
  const { contentLines, contentIndices } = filterSubLines(lines, format, true);
  const timeRegex = format === "sbv" ? SBV_TIME_REGEX : VTT_SRT_TIME;

  const groups: TimedGroup[] = [];
  let current: TimedGroup | undefined;
  let slot = 0;
  lines.forEach((line, index) => {
    if (timeRegex.test(line.trim())) {
      current = { timeLine: line.trim(), timeIndex: index, lineIdxs: [], texts: [] };
      groups.push(current);
    }
    if (contentIndices[slot] === index) {
      current?.lineIdxs.push(index);
      current?.texts.push(contentLines[slot]);
      slot++;
    }
  });
  return groups;
};

const parseTimedCues = (lines: string[], format: string, includeEmpty: boolean): SubtitleCue[] => {
  const cues: SubtitleCue[] = [];
  let n = 0;
  for (const { timeLine, texts } of groupTimedCues(lines, format)) {
    if (!includeEmpty && texts.length === 0) continue;
    const [startRaw, endRaw] = splitTimeLine(timeLine, format);
    const startMs = parseSrtVttTimeToMs(startRaw);
    const endMs = parseSrtVttTimeToMs(endRaw);
    if (startMs === null || endMs === null) continue;
    cues.push({ index: ++n, startMs, endMs, text: texts.join("\n") });
  }
  return cues;
};

/** ass:Dialogue 行直接 split(时间在行内,非独立时间行) */
const parseAssCues = (lines: string[], includeEmpty: boolean): SubtitleCue[] => {
  // assContentStartIndex = Text 字段起始列(format 行逗号数;默认 9);
  // Start/End 列号同样按 [Events] Format 声明(默认 1/2)。
  const { assContentStartIndex, assStartColumn, assEndColumn } = filterSubLines(lines, "ass");
  const cues: SubtitleCue[] = [];
  let n = 0;
  for (const line of lines) {
    if (!/^dialogue:/i.test(line.trim())) continue;
    const parts = line.split(",");
    if (parts.length <= assContentStartIndex) continue;
    // ASS Dialogue 字段顺序由 [Events] Format 声明,Start/End 列号见上。
    const startMs = parseAssTimeToMs(assDialogueField(parts, assStartColumn));
    const endMs = parseAssTimeToMs(assDialogueField(parts, assEndColumn));
    if (startMs === null || endMs === null) continue;
    const raw = parts.slice(assContentStartIndex).join(",").trim();
    const text = raw.replace(ASS_ALL_TAGS, "").replace(ASS_NEWLINE, "\n").trim();
    if (!includeEmpty && text === "") continue;
    const drawing = includeEmpty && ASS_DRAWING_MODE_REGEX.test(raw);
    cues.push({ index: ++n, startMs, endMs, text, ...(drawing && { drawing }) });
  }
  return cues;
};

/**
 * 解析字幕文本为带时间轴的 cue 数组。支持 srt / vtt / sbv / ass。
 * lrc 及未知格式返回 [](歌词无可靠 end 时间,字幕规范不适用)。
 */
export const parseCues = (text: string, format: string, includeEmpty = false): SubtitleCue[] => {
  if (!text.trim()) return [];
  // 裸秒 SRT 变体(0.00 --> 29.98)先归一成标准时间码;对规范文件是 no-op。
  // 面板源侧直接解析原始 sourceText,不归一的话源 cue 全部丢失。
  const lines = normalizeSrtVariantTimecodes(splitTextIntoLines(text), format);
  // SSA(v4.00)与 ASS 共用管线;调用方传的 format 可能是【物理扩展名】
  // (translatedTextExt,.ssa 源回写 .ssa)—— 不归一的话 .ssa 文件的对照
  // 校对面板永不渲染,而同内容粘贴(无扩展名,检测为 ass)又正常,行为自相矛盾。
  if (format === "ass" || format === "ssa") return parseAssCues(lines, includeEmpty);
  if (format === "srt" || format === "vtt" || format === "sbv") return parseTimedCues(lines, format, includeEmpty);
  return [];
};

export const formatSubtitleDuration = (ms: number): string => {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

export const formatCueRange = (startMs: number, endMs: number): string =>
  `${formatSubtitleDuration(startMs)} → ${formatSubtitleDuration(endMs)}`;

export const inspectSubtitleSource = (text: string, format: string | null): { cueCount: number; durationMs: number | null } => {
  if (!text.trim() || !format || format === "error") return { cueCount: 0, durationMs: null };
  if (format === "lrc") {
    const { contentLines } = filterSubLines(splitTextIntoLines(text), "lrc");
    return { cueCount: contentLines.length, durationMs: null };
  }
  const cues = parseCues(text, format, false);
  let maxEndMs = 0;
  for (const cue of cues) {
    if (cue.endMs > maxEndMs) maxEndMs = cue.endMs;
  }
  return { cueCount: cues.length, durationMs: cues.length > 0 ? maxEndMs : null };
};

// ─── 译文回写(对照校对编辑后导出)────────────────────────────────────────

export const reviewedTimedCues = (lines: string[], format: string, edits: Map<number, string>) => {
  const byTimeLine = new Map<number, string>();
  let index = 0;
  for (const { timeLine, timeIndex } of groupTimedCues(lines, format)) {
    const [s, e] = splitTimeLine(timeLine, format);
    if (parseSrtVttTimeToMs(s) === null || parseSrtVttTimeToMs(e) === null) continue;
    const text = edits.get(++index);
    if (text !== undefined) byTimeLine.set(timeIndex, splitTextIntoLines(text).filter((line) => line.trim()).join("\n"));
  }
  return byTimeLine;
};

/** srt / vtt / sbv:把第 n 个 cue 的内容行替换为新文本(首行位置放全部新行,
 *  其余原内容行删除);时间码/序号/空行保留。index 与 parseCues 严格对齐。 */
const replaceTimedCueText = (lines: string[], format: string, newTextByIndex: Map<number, string>, includeEmpty: boolean): string => {
  const insertAfter = new Map<number, string[]>();
  const replaceByFirst = new Map<number, string[]>();
  const removeLines = new Set<number>();
  let n = 0;
  for (const { timeLine, timeIndex, lineIdxs } of groupTimedCues(lines, format)) {
    if (!includeEmpty && lineIdxs.length === 0) continue;
    const [s, e] = splitTimeLine(timeLine, format);
    if (parseSrtVttTimeToMs(s) === null || parseSrtVttTimeToMs(e) === null) continue; // 同 parseTimedCues 跳过
    n++;
    const nt = newTextByIndex.get(n);
    if (nt === undefined) continue;
    // A blank line ends a timed cue. Keep an invisible body for intentional clearing.
    const body = splitTextIntoLines(nt).filter((line) => line.trim());
    if (lineIdxs.length === 0) {
      if (body.length > 0) {
        if (lines[timeIndex + 1] === " ") replaceByFirst.set(timeIndex + 1, body);
        else insertAfter.set(timeIndex, body);
      }
      continue;
    }
    replaceByFirst.set(lineIdxs[0], body.length ? body : [" "]);
    for (const li of lineIdxs.slice(1)) removeLines.add(li);
  }
  const out: string[] = [];
  lines.forEach((line, idx) => {
    const rep = replaceByFirst.get(idx);
    if (rep) out.push(...rep);
    else if (!removeLines.has(idx)) out.push(line);
    const insert = insertAfter.get(idx);
    if (insert) out.push(...insert);
  });
  return out.join("\n");
};

/** 校对只编辑可见文字。按字符差异移动标签边界，保留未改段落的覆盖标签和换行种类。 */
const editAssDialogue = (original: string, edited: string): string => {
  const rawChars: string[] = [];
  const tags: { at: number; raw: string }[] = [];
  for (const token of original.match(/\{[^}]*\}|\\[Nn]|[\s\S]/gu) ?? []) {
    if (token.startsWith("{") && token.endsWith("}")) tags.push({ at: rawChars.length, raw: token });
    else rawChars.push(token);
  }
  const visible = rawChars.map((c) => c === "\\N" || c === "\\n" ? "\n" : c).join("");
  const newText = edited.replace(/\r\n?/g, "\n");
  if (visible.trim() === newText) return original;
  if (!tags.length && !rawChars.includes("\\n")) return newText.replace(/\n/g, "\\N");

  const output = Array.from(newText, (c) => c === "\n" ? "\\N" : c);
  const boundaries = [0];
  // 整句重写时限制字符比对的开销，超限后把整句作为一次替换。
  const changes = diffChars(visible, newText, { maxEditLength: 512 }) ?? [
    { count: rawChars.length, removed: true, added: false },
    { count: output.length, removed: false, added: true },
  ];
  let oldPos = 0;
  let newPos = 0;
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (change.added) {
      newPos += change.count;
    } else if (change.removed) {
      // 同一替换区间内按原相对位置保留标签；区间两端与未编辑文本精确对齐。
      const inserted = changes[i + 1]?.added ? changes[++i].count : 0;
      for (let n = 1; n <= change.count; n++) boundaries.push(newPos + Math.round(n * inserted / change.count));
      oldPos += change.count;
      newPos += inserted;
    } else {
      for (let n = 0; n < change.count; n++) {
        output[newPos] = rawChars[oldPos++];
        boundaries.push(++newPos);
      }
    }
  }
  output.push("");
  for (let i = tags.length - 1; i >= 0; i--) {
    const pos = boundaries[tags[i].at];
    output[pos] = tags[i].raw + output[pos];
  }
  return output.join("");
};

/** ass:替换 Dialogue 的 Text 字段，保留前缀字段。 */
const replaceAssCueText = (lines: string[], newTextByIndex: Map<number, string>, includeEmpty: boolean): string => {
  const { assContentStartIndex, assStartColumn, assEndColumn } = filterSubLines(lines, "ass");
  let n = 0;
  return lines
    .map((line) => {
      if (!/^dialogue:/i.test(line.trim())) return line;
      const parts = line.split(",");
      if (parts.length <= assContentStartIndex) return line;
      if (parseAssTimeToMs(assDialogueField(parts, assStartColumn)) === null || parseAssTimeToMs(assDialogueField(parts, assEndColumn)) === null) return line;
      const original = parts.slice(assContentStartIndex).join(",").trim();
      const text = original.replace(ASS_ALL_TAGS, "").replace(ASS_NEWLINE, "\n").trim();
      if (!includeEmpty && text === "") return line; // 同 parseAssCues 跳过,保持 index 对齐
      n++;
      const nt = newTextByIndex.get(n);
      if (nt === undefined) return line;
      if (ASS_DRAWING_MODE_REGEX.test(original)) return line;
      return [...parts.slice(0, assContentStartIndex), editAssDialogue(original, nt)].join(",");
    })
    .join("\n");
};

/**
 * 把编辑后的译文按 cue index(parseCues 的 1-based index)写回字幕,保留时间码/
 * 序号/空行/结构。newTextByIndex 里没有的 index 保持原文。lrc/未知格式原样返回。
 */
export const replaceCueText = (text: string, format: string, newTextByIndex: Map<number, string>, includeEmpty = false): string => {
  if (!text.trim()) return text;
  // 与 parseCues 同一份归一:parse 与回写看到的物理行必须一致,cue index 才对得齐
  const lines = normalizeSrtVariantTimecodes(splitTextIntoLines(text), format);
  // ssa 归一同 parseCues —— 只归一 parse 不归一写回的话,.ssa 面板能渲染但
  // 「应用并下载」原样返回未编辑的译文。
  if (format === "ass" || format === "ssa") return replaceAssCueText(lines, newTextByIndex, includeEmpty);
  if (format === "srt" || format === "vtt" || format === "sbv") return replaceTimedCueText(lines, format, newTextByIndex, includeEmpty);
  return text;
};

// ─── 对照校对行(行级视图,含 lrc)──────────────────────────────────────────

/** Rows in translated-only output retain the order of timing records, including empty cues. */
export interface ReviewRow {
  index: number;
  timing: string;
  startMs?: number;
  endMs?: number;
  text: string;
  editable: boolean;
}

export const parseReviewRows = (text: string, format: string): ReviewRow[] => {
  if (format === "lrc") {
    const lines = splitTextIntoLines(text);
    const { contentIndices, contentLines } = filterSubLines(lines, "lrc");
    const textByLine = new Map(contentIndices.map((index, slot) => [index, contentLines[slot]]));
    return lines.flatMap((line, index) => {
      // 翻译时会拼接时间标签，校对时忽略标签之间的空白，回写时保留原格式。
      const timing = line.match(LRC_LEADING_TAGS)?.[0].replace(/\s+/g, "") ?? "";
      const text = textByLine.get(index) ?? "";
      return timing || text ? [{ index: index + 1, timing, text, editable: true }] : [];
    });
  }
  return parseCues(text, format, true).map(({ index, startMs, endMs, text, drawing }) => ({
    index, timing: `${startMs}:${endMs}`, startMs, endMs, text, editable: !drawing,
  }));
};

export interface ReviewPair {
  index: number;
  timing: string;
  startMs?: number;
  endMs?: number;
  src: string;
  trg: string;
  /** 译文里存在该 index 的 cue(replaceCueText 写得回去)才可编辑 */
  editable: boolean;
}

export const buildReviewPairs = (
  sourceText: string,
  sourceFormat: string | null,
  translatedText: string,
  translatedFormat: string | null,
): ReviewPair[] => {
  const src = parseReviewRows(sourceText, sourceFormat ?? "");
  const trg = parseReviewRows(translatedText, translatedFormat ?? "");
  if (sourceFormat !== "lrc" && (src.length !== trg.length || src.some((row, i) => row.timing !== trg[i].timing))) {
    return [];
  }
  const byIndex = new Map(trg.map((row) => [row.index, row]));
  return src.flatMap((row) => {
    const target = byIndex.get(row.index);
    if (!target || target.timing !== row.timing || (!row.text && !target.text)) return [];
    return [{ index: row.index, timing: row.timing, startMs: row.startMs, endMs: row.endMs, src: row.text, trg: target.text, editable: target.editable }];
  });
};

export const replaceReviewText = (text: string, format: string, edits: Map<number, string>): string => {
  if (format !== "lrc") return replaceCueText(text, format, edits, true);
  return splitTextIntoLines(text).map((line, index) => {
    const edit = edits.get(index + 1);
    if (edit === undefined) return line;
    const timing = line.match(LRC_LEADING_TAGS)?.[0].trim() ?? "";
    return [timing, edit.replace(/\r\n?|\n/g, " ").trim()].filter(Boolean).join(" ");
  }).join("\n");
};
