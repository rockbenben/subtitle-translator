import { diffArrays } from "diff";
import type { DiffRow } from "./diffEngine";

export interface RedlineSegment {
  type: "same" | "del" | "ins";
  text: string;
}

export interface RedlineExportMeta {
  title: string;
  aLabel: string;
  bLabel: string;
  lang?: string;
  dir?: "ltr" | "rtl";
  labels?: {
    deleted?: string;
    added?: string;
    statsSummary?: string;
  };
}

const REDLINE_MAX_PAIR_LEN = 5000;

let cachedSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    cachedSegmenter = typeof Intl !== "undefined" && "Segmenter" in Intl
      ? new Intl.Segmenter(undefined, { granularity: "word" })
      : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/** Tokenize text into word/number/punctuation/whitespace units for readable redline diffs. */
export function tokenizeForRedline(text: string): string[] {
  if (text === "") return [];
  const segmenter = getWordSegmenter();
  if (segmenter) {
    const out: string[] = [];
    for (const part of segmenter.segment(text)) {
      if (part.segment !== "") out.push(part.segment);
    }
    return out;
  }
  return text.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [text];
}

function pushMergedSegment(out: RedlineSegment[], type: RedlineSegment["type"], text: string) {
  if (!text) return;
  const prev = out[out.length - 1];
  if (prev && prev.type === type) {
    prev.text += text;
  } else {
    out.push({ type, text });
  }
}

/** Build word/token-level redline segments between two lines. */
export function buildRedlineSegments(
  aText: string,
  bText: string,
  opts?: { ignoreCase?: boolean },
): RedlineSegment[] {
  if (aText === "" && bText === "") return [];
  if (aText.length + bText.length > REDLINE_MAX_PAIR_LEN) {
    const out: RedlineSegment[] = [];
    if (aText) out.push({ type: "del", text: aText });
    if (bText) out.push({ type: "ins", text: bText });
    return out;
  }

  const aTokens = tokenizeForRedline(aText);
  const bTokens = tokenizeForRedline(bText);
  const ignoreCase = !!opts?.ignoreCase;

  const parts = diffArrays(aTokens, bTokens, {
    comparator: ignoreCase
      ? (l, r) => l.toLowerCase() === r.toLowerCase()
      : (l, r) => l === r,
  });

  const out: RedlineSegment[] = [];
  let aIdx = 0;
  let bIdx = 0;
  let pendingDel = "";
  let pendingIns = "";

  const flushPending = () => {
    if (pendingDel) {
      pushMergedSegment(out, "del", pendingDel);
      pendingDel = "";
    }
    if (pendingIns) {
      pushMergedSegment(out, "ins", pendingIns);
      pendingIns = "";
    }
  };

  for (const part of parts) {
    const count = part.count;
    if (part.removed) {
      pendingDel += aTokens.slice(aIdx, aIdx + count).join("");
      aIdx += count;
    } else if (part.added) {
      pendingIns += bTokens.slice(bIdx, bIdx + count).join("");
      bIdx += count;
    } else {
      flushPending();
      // Keep revised-side (B) casing for common runs when ignoreCase is enabled.
      pushMergedSegment(out, "same", bTokens.slice(bIdx, bIdx + count).join(""));
      aIdx += count;
      bIdx += count;
    }
  }
  flushPending();

  return out;
}

/** Convert one DiffRow into redline segments. */
export function rowToRedlineSegments(row: DiffRow, ignoreCase = false): RedlineSegment[] {
  if (row.kind === "same") {
    const text = row.bText ?? row.aText ?? "";
    return text ? [{ type: "same", text }] : [];
  }
  if (row.kind === "del") {
    const text = row.aText ?? "";
    return text ? [{ type: "del", text }] : [];
  }
  if (row.kind === "add") {
    const text = row.bText ?? "";
    return text ? [{ type: "ins", text }] : [];
  }
  return buildRedlineSegments(row.aText ?? "", row.bText ?? "", { ignoreCase });
}

/** Export diff rows as CriticMarkup Markdown. */
export function formatCriticMarkup(rows: DiffRow[], opts?: { ignoreCase?: boolean }): string {
  const ignoreCase = !!opts?.ignoreCase;
  return rows
    .map((row) => {
      if (row.kind === "same") return row.bText ?? row.aText ?? "";
      if (row.kind === "del") return row.aText ? `{--${row.aText}--}` : "";
      if (row.kind === "add") return row.bText ? `{++${row.bText}++}` : "";

      const segs = buildRedlineSegments(row.aText ?? "", row.bText ?? "", { ignoreCase });
      let line = "";
      for (let i = 0; i < segs.length; i++) {
        const cur = segs[i];
        const next = segs[i + 1];
        if (cur.type === "del" && next?.type === "ins") {
          line += `{~~${cur.text}~>${next.text}~~}`;
          i++;
        } else if (cur.type === "same") {
          line += cur.text;
        } else if (cur.type === "del") {
          line += `{--${cur.text}--}`;
        } else {
          line += `{++${cur.text}++}`;
        }
      }
      return line;
    })
    .join("\n");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Export diff rows as a standalone HTML document with <del>/<ins> and print CSS. */
export function formatRedlineHtml(
  rows: DiffRow[],
  meta: RedlineExportMeta,
  opts?: { ignoreCase?: boolean },
): string {
  const ignoreCase = !!opts?.ignoreCase;
  const lang = escapeHtml(meta.lang || "en");
  const dir = meta.dir === "rtl" ? "rtl" : "ltr";
  const title = escapeHtml(meta.title);
  const aLabel = escapeHtml(meta.aLabel);
  const bLabel = escapeHtml(meta.bLabel);
  const deletedLabel = escapeHtml(meta.labels?.deleted ?? "Deleted");
  const addedLabel = escapeHtml(meta.labels?.added ?? "Added");
  const statsHtml = meta.labels?.statsSummary
    ? `<span class="stats">${escapeHtml(meta.labels.statsSummary)}</span>`
    : "";

  const bodyLines = rows
    .map((row) => {
      const segs = rowToRedlineSegments(row, ignoreCase);
      const lineCls = row.kind === "del" ? "line line-del" : row.kind === "add" ? "line line-add" : "line";
      const hasText = segs.some((s) => s.text !== "");
      if (!hasText) {
        return `<p class="${lineCls}" dir="auto"><br></p>`;
      }
      const inner = segs
        .map((seg) => {
          const escaped = escapeHtml(seg.text);
          if (seg.type === "del") return `<del class="deletion">${escaped}</del>`;
          if (seg.type === "ins") return `<ins class="insertion">${escaped}</ins>`;
          return escaped;
        })
        .join("");
      return `<p class="${lineCls}" dir="auto">${inner}</p>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root {
    --bg: #ffffff;
    --surface: #f8fafc;
    --text: #111827;
    --muted: #4b5563;
    --border: #e5e7eb;
    --del: #b91c1c;
    --del-bg: rgba(220, 38, 38, 0.14);
    --del-line: rgba(220, 38, 38, 0.06);
    --ins: #15803d;
    --ins-bg: rgba(21, 128, 61, 0.14);
    --ins-line: rgba(21, 128, 61, 0.06);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0e1116;
      --surface: #161b22;
      --text: #f0f3f8;
      --muted: #9ca6b8;
      --border: #30363d;
      --del: #f87171;
      --del-bg: rgba(248, 113, 113, 0.2);
      --del-line: rgba(248, 113, 113, 0.09);
      --ins: #4ade80;
      --ins-bg: rgba(74, 222, 128, 0.2);
      --ins-line: rgba(74, 222, 128, 0.09);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 20px;
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans", sans-serif;
    font-size: 15px;
    line-height: 1.75;
    -webkit-font-smoothing: antialiased;
  }
  .doc {
    max-width: 820px;
    margin: 0 auto;
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    padding: 12px 16px;
    margin-bottom: 24px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 13px;
    color: var(--muted);
  }
  .sides {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    color: var(--text);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .legend {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .line {
    margin: 0;
    padding: 2px 10px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border-radius: 4px;
  }
  .line-del { background: var(--del-line); }
  .line-add { background: var(--ins-line); }
  del.deletion {
    color: var(--del);
    background: var(--del-bg);
    text-decoration: line-through;
    padding: 0 2px;
    border-radius: 2px;
  }
  ins.insertion {
    color: var(--ins);
    background: var(--ins-bg);
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: 0 2px;
    border-radius: 2px;
  }
  @page {
    margin: 16mm;
  }
  @media print {
    :root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --text: #111827;
      --muted: #4b5563;
      --border: #d1d5db;
      --del: #b91c1c;
      --del-bg: rgba(220, 38, 38, 0.14);
      --del-line: rgba(220, 38, 38, 0.06);
      --ins: #15803d;
      --ins-bg: rgba(21, 128, 61, 0.14);
      --ins-line: rgba(21, 128, 61, 0.06);
    }
    body {
      padding: 0;
      background: #ffffff;
      color: #111827;
      print-color-adjust: exact;
      -webkit-print-color-adjust: exact;
    }
    .doc { max-width: none; }
    .header { break-inside: avoid; }
    .line { break-inside: avoid; }
  }
</style>
</head>
<body>
<main class="doc">
  <header class="header">
    <div class="sides">
      <span>${aLabel}</span>
      <span aria-hidden="true">→</span>
      <span>${bLabel}</span>
    </div>
    <div class="meta">
      ${statsHtml}
      <span class="legend">
        <del class="deletion">${deletedLabel}</del>
        <ins class="insertion">${addedLabel}</ins>
      </span>
    </div>
  </header>
  <article class="content">
${bodyLines}
  </article>
</main>
</body>
</html>`;
}

// A zero-sized hidden iframe can produce blank PDFs in WebKit and Firefox.
// Keep the report open for manual printing if the browser suppresses the dialog.
export async function printRedlineHtml(html: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const report = window.open("", "_blank");
    if (!report) return false;
    report.opener = null;
    const doc = report.document;
    doc.open();
    doc.write(html);
    doc.close();
    await doc.fonts.ready;
    if (report.closed || report.document !== doc) return false;
    report.focus();
    report.print();
    return true;
  } catch {
    return false;
  }
}
