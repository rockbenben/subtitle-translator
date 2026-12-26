import { PREVIEW_CHARS, DIFF_WINDOW_CHARS as WINDOW, sliceTextAtCodePointBoundaries, truncate } from "@/app/lib/largeTextPolicy";
import type { DiffResult } from "@/app/components/diff/diffEngine";
import { firstChangeOffsets, type ComparisonOptions } from "./formats";

// Virtualizing rows does not help when a minified document is a single row.
// Keep the first change visible and leave the original strings intact for export.

function linePreview(options: ComparisonOptions, a?: string, b?: string) {
  if ((a?.length ?? 0) <= PREVIEW_CHARS && (b?.length ?? 0) <= PREVIEW_CHARS) return [a, b] as const;
  const [left, right] = a && b && a !== b ? firstChangeOffsets(a, b, options) : [0, 0];
  function clip(offset: number, text?: string) {
    if (!text || text.length <= WINDOW) return text;
    const start = Math.max(0, Math.min(offset - WINDOW / 2, text.length - WINDOW));
    const end = start + WINDOW;
    return (start ? "…" : "") + sliceTextAtCodePointBoundaries(text, start, end) + (end < text.length ? "…" : "");
  }
  return [clip(left, a), clip(right, b)] as const;
}

export function previewDiff(result: DiffResult, options: ComparisonOptions = {}): DiffResult {
  const long = (row: DiffResult["rows"][number]) =>
    (row.aText?.length ?? 0) > PREVIEW_CHARS || (row.bText?.length ?? 0) > PREVIEW_CHARS;
  if (!result.rows.some(long)) return result;
  const rows = result.rows.map((row) => {
    if (!long(row)) return row;
    const [aText, bText] = linePreview(options, row.aText, row.bText);
    return { ...row, aText, bText };
  });
  const { first } = result;
  const original = result.rows[first.rowIndex];
  const [before, after] = original && first.before === original.aText && first.after === original.bText
    ? [rows[first.rowIndex].aText, rows[first.rowIndex].bText]
    : linePreview(options, first.before, first.after);
  const field = first.field && { ...first.field, before, after, name: first.field.name && truncate(first.field.name, WINDOW) };
  return { ...result, rows, first: { ...first, before, after, field } };
}
