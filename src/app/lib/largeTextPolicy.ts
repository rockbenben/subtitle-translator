// File.size is measured in bytes. JS string lengths are UTF-16 code units.
// Keep these decisions independent: a large upload can still be editable.
const DECODE_BYTES = 128 * 1024;
const COMPUTE_CHARS = 128 * 1024;
const SYNC_DIFF_CHARS = 1_024;
const FIXED_ROWS_CHARS = 8_192;
const EXPORT_WORKER_ENTRIES = 500;

// Budget two bytes per UTF-16 code unit without encoding or scanning the input.
// File/Blob handles already expose byte sizes.
export const textBytes = (text: string) => 2 * text.length;
export const WORKER_LIMITS = {
  parallel: 2,
  exclusiveBytes: 16 * 1024 * 1024,
  idleMs: 15_000,
  timeoutMs: 60_000,
  grammarLoadMs: 10_000,
  syntaxScanMs: 250,
};

export const MAX_CHAR_LENGTH = 250_000;
// A typical SRT cue spans four lines, including the blank separator.
const MAX_LINES = 8_192;
const MAX_LINE_CHARS = 48_000;
export const PREVIEW_CHARS = 32_000;
const PREVIEW_LINES = 1_000;

// Keep DOM-heavy views and per-line algorithms within their own budgets.
export const MAX_GUTTER_LINES = 2_000;
export const DIFF_WINDOW_CHARS = 8_192;
export const MAX_DIFF_PAIR_CHARS = 5_000;
export const MAX_HIGHLIGHT_CHARS = 250_000;
export const MAX_HIGHLIGHT_LINE_LEN = 10_000;
export const MAX_SPLIT_CARDS = 500;
export const JSON_COMPARE_LINES = 2_000;
export const JSON_PREVIEW_CHARS = 512 * 1024;
export const MARKDOWN_PREVIEW_CHARS = 150_000;
export const MAX_PREVIEW_TABLE_CELLS = 5_000;

export const CONVERSION_WHOLE_CHARS = 8_000;
export const CONVERSION_LINES_CHARS = 50_000;
export const CONVERSION_LINE_CHARS = 2_000;

export const shouldDecodeInWorker = (file: Pick<File, "size">) => file.size >= DECODE_BYTES;
export const shouldComputeInWorker = (source: string, target = "") => source.length + target.length >= COMPUTE_CHARS;
// Aggregate before joining or encoding. Many short entries also cost time
// in JSZip even if the payload is small.
export const shouldExportInWorker = (length: number, count = 1) =>
  length >= COMPUTE_CHARS || count >= EXPORT_WORKER_ENTRIES;

// Character-level comparison can be quadratic even for a single pair of lines.
export const shouldDiffInWorker = (a: string, b: string) => a.length + b.length > SYNC_DIFF_CHARS;

// Wrapping a minified line can dominate layout even on a truncated preview.
// Check only the displayed value, never the full hidden document.
export function needsHorizontalScroll(displayText: string) {
  if (displayText.length < FIXED_ROWS_CHARS) return false;
  const breaks = /[\r\n]/g;
  let start = 0;
  let match;
  while ((match = breaks.exec(displayText))) {
    if (match.index - start >= FIXED_ROWS_CHARS) return true;
    start = breaks.lastIndex;
  }
  return displayText.length - start >= FIXED_ROWS_CHARS;
}

// Ant Design autosize copies the value into a hidden textarea and forces
// synchronous layout. Long values already fill the maximum visible rows.
export function textAreaSizing(text: string, minRows: number, maxRows: number) {
  return text.length >= FIXED_ROWS_CHARS ? { rows: maxRows } : { autoSize: { minRows, maxRows } };
}

// Move only cuts inside a surrogate pair inward. Preserve lone units in the input.
export function sliceTextAtCodePointBoundaries(text: string, start: number, end = text.length) {
  const splitsPair = (index: number) => (text.codePointAt(index - 1) ?? 0) > 0xffff;
  return text.slice(splitsPair(start) ? start + 1 : start, splitsPair(end) ? end - 1 : end);
}

export const truncate = (str: string, num = PREVIEW_CHARS): string =>
  str.length <= num ? str : `${sliceTextAtCodePointBoundaries(str, 0, num)}...`;

// Bound the scan even for a minified document. Once the total size is
// enough to trigger preview, only the visible prefix needs a line count.
function previewEnd(text: string, maxChars: number) {
  const oversized = text.length > maxChars;
  if (!oversized && text.length < MAX_LINES) return null;
  const prefix = oversized ? text.slice(0, PREVIEW_CHARS) : text;
  let end = Math.min(PREVIEW_CHARS, maxChars);
  let line = 1;
  let start = 0;
  const breaks = /\r\n?|\n/g;
  let match;
  while ((match = breaks.exec(prefix))) {
    if (match.index - start > MAX_LINE_CHARS || line === MAX_LINES) return end;
    if (line === PREVIEW_LINES) {
      end = Math.min(end, match.index);
      if (oversized) return end;
    }
    line++;
    start = breaks.lastIndex;
  }
  return oversized || text.length - start > MAX_LINE_CHARS ? end : null;
}

export const needsTextPreview = (text: string) => previewEnd(text, MAX_CHAR_LENGTH) !== null;

export function getTextPreview(text: string, maxChars = MAX_CHAR_LENGTH) {
  const end = previewEnd(text, maxChars);
  if (end === null) return { isTooLong: false, displayText: text };
  // A sliced string can pin its entire backing document in cached component
  // props. Copy only the bounded preview, preserving arbitrary UTF-16 units.
  return { isTooLong: true, displayText: structuredClone(truncate(text, end)) };
}
