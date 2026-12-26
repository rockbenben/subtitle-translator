import type { DiffRow } from "./diffEngine";

export interface DisplayItem { kind: "row" | "fold"; row?: DiffRow; index?: number; foldCount?: number; foldKey?: number; foldStart?: number; }

/** Collapse runs of same rows into a fold marker, keeping `context` unchanged
 *  lines above/below each change. A fold whose key is in `expanded` is rendered
 *  in full (user clicked to expand it). */
export function buildDisplay(rows: DiffRow[], diffOnly: boolean, expanded: ReadonlySet<number>, context: number): DisplayItem[] {
  if (!diffOnly) return rows.map((row, index) => ({ kind: "row", row, index }));
  const out: DisplayItem[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") {
      out.push({ kind: "row", row: rows[i], index: i });
      i++;
      continue;
    }
    let j = i;
    while (j < rows.length && rows[j].kind === "same") j++;
    const runLen = j - i;
    const head = i === 0 ? 0 : context;
    const tail = j === rows.length ? 0 : context;
    if (runLen <= head + tail || expanded.has(i)) {
      for (let k = i; k < j; k++) out.push({ kind: "row", row: rows[k], index: k });
    } else {
      for (let k = i; k < i + head; k++) out.push({ kind: "row", row: rows[k], index: k });
      out.push({ kind: "fold", foldCount: runLen - head - tail, foldKey: i, foldStart: i + head });
      for (let k = j - tail; k < j; k++) out.push({ kind: "row", row: rows[k], index: k });
    }
    i = j;
  }
  return out;
}
