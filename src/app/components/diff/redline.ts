import { MAX_DIFF_PAIR_CHARS as REDLINE_MAX_PAIR_LEN } from "@/app/lib/largeTextPolicy";
import { diffArrays } from "diff";
import { syntaxThemeCss, syntaxThemePicker } from "./syntaxThemes";
import { buildDisplay } from "./displayRows";
import type { DiffRow } from "./diffEngine";
import {
  SYNTAX_CLASS_SUFFIX,
  sliceSyntaxTokens,
  type DiffHighlightLines,
  type SyntaxToken,
} from "./syntaxTypes";

export interface RedlineSegment {
  type: "same" | "del" | "ins";
  text: string;
}

export interface RedlineExportMeta {
  title: string;
  aLabel: string;
  bLabel: string;
  lang?: string;
  syntaxTheme?: string;
  dir?: "ltr" | "rtl";
  labels?: {
    deleted?: string;
    added?: string;
    theme?: string;
    statsSummary?: string;
  };
}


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

function renderHtmlWithSyntax(
  lineText: string,
  tokens: readonly SyntaxToken[] | undefined,
  start: number,
  end: number,
  fallbackText: string,
): string {
  if (!tokens || tokens.length === 0 || lineText.slice(start, end) !== fallbackText) {
    return escapeHtml(fallbackText);
  }
  return sliceSyntaxTokens(lineText, tokens, start, end)
    .map((part) => {
      const escaped = escapeHtml(part.text);
      return part.category
        ? `<span class="hl-${SYNTAX_CLASS_SUFFIX[part.category]}">${escaped}</span>`
        : escaped;
    })
    .join("");
}

const SYNTAX_LIGHT_VARS = `    --hl-cm: #57606a;
    --hl-kw: #5935ad;
    --hl-st: #075b78;
    --hl-cn: #704d09;
    --hl-fn: #0550ae;
    --hl-ty: #804609;
    --hl-vr: #334155;
    --hl-pr: #0550ae;
    --hl-tg: #5935ad;
    --hl-sl: #0550ae;
    --hl-in: #075b78;
    --hl-dl: #5935ad;`;

const SYNTAX_DARK_VARS = `      --hl-cm: #a3acba;
      --hl-kw: #c4abff;
      --hl-st: #83dbfd;
      --hl-cn: #f6ce86;
      --hl-fn: #79baff;
      --hl-ty: #ffbe79;
      --hl-vr: #d5dfed;
      --hl-pr: #79c0ff;
      --hl-tg: #c4abff;
      --hl-sl: #79baff;
      --hl-in: #83dbfd;
      --hl-dl: #c4abff;`;

const SYNTAX_RULES_CSS = `
  .hl-cm { color: var(--hl-cm); }
  .hl-kw { color: var(--hl-kw); }
  .hl-st { color: var(--hl-st); }
  .hl-cn { color: var(--hl-cn); }
  .hl-fn { color: var(--hl-fn); }
  .hl-ty { color: var(--hl-ty); }
  .hl-vr { color: var(--hl-vr); }
  .hl-pr { color: var(--hl-pr); }
  .hl-tg { color: var(--hl-tg); }
  .hl-sl { color: var(--hl-sl); }
  .hl-in { color: var(--hl-in); }
  .hl-dl { color: var(--hl-dl); }
  del.deletion [class^="hl-"], ins.insertion [class^="hl-"] { color: inherit; }
  article.content[data-language] .line { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 14px; line-height: 1.6; }`;

/** Export diff rows as a standalone HTML document with <del>/<ins> and print CSS. */
export function formatRedlineHtml(
  rows: DiffRow[],
  meta: RedlineExportMeta,
  opts?: {
    ignoreCase?: boolean;
    view?: "split" | "unified" | "redline";
    fold?: { context: number; expanded?: ReadonlySet<number>; label: (count: number) => string };
    highlight?: DiffHighlightLines | null;
  },
): string {
  const ignoreCase = !!opts?.ignoreCase;
  const highlight = opts?.highlight ?? null;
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

  const view = opts?.view ?? "redline";
  const cell = (
    text: string | undefined,
    number: number | undefined,
    kind: "same" | "del" | "add",
    spans: DiffRow["aSpans"],
    tokens: readonly SyntaxToken[] | undefined,
  ) => {
    const isGap = number === undefined && text === undefined;
    const cellKind = isGap ? "gap" : kind;
    const sign = cellKind === "del" ? "−" : cellKind === "add" ? "+" : "";
    const lineText = text ?? "";
    let content: string;
    if (spans && cellKind !== "same" && cellKind !== "gap") {
      let offset = 0;
      content = spans.map((span) => {
        const start = offset;
        const end = start + span.text.length;
        offset = end;
        if (!span.changed) {
          return renderHtmlWithSyntax(lineText, tokens, start, end, span.text);
        }
        const inner = escapeHtml(span.text);
        return cellKind === "del"
          ? `<del class="deletion">${inner}</del>`
          : `<ins class="insertion">${inner}</ins>`;
      }).join("");
    } else {
      content = renderHtmlWithSyntax(lineText, tokens, 0, lineText.length, lineText);
    }
    return `<div class="diff-cell line-${cellKind}"><span class="line-no">${number ?? ""}</span><span class="line-sign" aria-hidden="true">${sign}</span><span class="line-text" dir="auto">${content}</span></div>`;
  };
  const comparisonLine = (row: DiffRow) => {
    const aTokens = row.aLine !== undefined ? highlight?.aLines.get(row.aLine) : undefined;
    const bTokens = row.bLine !== undefined ? highlight?.bLines.get(row.bLine) : undefined;
    const left = cell(row.aText, row.aLine, row.kind === "del" || row.kind === "mod" ? "del" : "same", row.aSpans, aTokens);
    const right = cell(row.bText, row.bLine, row.kind === "add" || row.kind === "mod" ? "add" : "same", row.bSpans, row.kind === "same" ? (bTokens ?? aTokens) : bTokens);
    if (view === "split") return `<div class="diff-pair">${left}${right}</div>`;
    if (row.kind === "same" || row.kind === "add") return right;
    return row.kind === "del" ? left : left + right;
  };
  const redline = (row: DiffRow) => {
      const segs = rowToRedlineSegments(row, ignoreCase);
      const lineCls = row.kind === "del" ? "line line-del" : row.kind === "add" ? "line line-add" : "line";
      const hasText = segs.some((s) => s.text !== "");
      if (!hasText) {
        return `<p class="${lineCls}" dir="auto"><br></p>`;
      }
      const bLineText = row.bText ?? row.aText ?? "";
      const bTokens = row.bLine !== undefined
        ? highlight?.bLines.get(row.bLine)
        : row.aLine !== undefined
          ? highlight?.aLines.get(row.aLine)
          : undefined;
      let bPos = 0;
      const inner = segs
        .map((seg) => {
          if (seg.type === "del") return `<del class="deletion">${escapeHtml(seg.text)}</del>`;
          const start = bPos;
          const end = start + seg.text.length;
          bPos = end;
          if (seg.type === "ins") return `<ins class="insertion">${escapeHtml(seg.text)}</ins>`;
          return renderHtmlWithSyntax(bLineText, bTokens, start, end, seg.text);
        })
        .join("");
      return `<p class="${lineCls}" dir="auto">${inner}</p>`;
  };
  const renderRow = view === "redline" ? redline : comparisonLine;
  const fold = opts?.fold;
  const bodyLines = fold
    ? buildDisplay(rows, true, fold.expanded ?? new Set(), fold.context).map((item) => {
        if (item.kind !== "fold") return renderRow(item.row!);
        const start = item.foldStart ?? 0;
        const count = item.foldCount ?? 0;
        const hidden = rows.slice(start, start + count).map(renderRow).join("\n");
        return `<details class="fold-group"><summary class="fold">${escapeHtml(fold.label(count))}</summary>\n${hidden}\n</details>`;
      }).join("\n")
    : rows.map(renderRow).join("\n");

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --surface: #f8fafc;
    --text: #111827;
    --muted: #4b5563;
    --border: #e5e7eb;
    --del: #991b1b;
    --del-bg: rgba(220, 38, 38, 0.14);
    --del-line: rgba(220, 38, 38, 0.06);
    --ins: #11612e;
    --ins-bg: rgba(21, 128, 61, 0.14);
    --ins-line: rgba(21, 128, 61, 0.06);${highlight ? `\n${SYNTAX_LIGHT_VARS}` : ""}
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0e1116;
      --surface: #161b22;
      --text: #f0f3f8;
      --muted: #9ca6b8;
      --border: #30363d;
      --del: #ff9d94;
      --del-bg: rgba(248, 113, 113, 0.2);
      --del-line: rgba(248, 113, 113, 0.09);
      --ins: #7ee8a2;
      --ins-bg: rgba(74, 222, 128, 0.2);
      --ins-line: rgba(74, 222, 128, 0.09);${highlight ? `\n${SYNTAX_DARK_VARS}` : ""}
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
  .fold { display: block; list-style: none; cursor: pointer; user-select: none; text-align: center; color: var(--muted); background: var(--surface); font-size: 12px; padding: 5px 10px; margin: 4px 0; border-block: 1px solid var(--border); }
  .fold::-webkit-details-marker { display: none; }
  .fold:hover { color: var(--text); }
  .fold:focus-visible { outline: 2px solid var(--muted); outline-offset: -2px; }
  .fold-group[open] > .fold { display: none; }
  .content-diff { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  .content-diff .fold { margin: 0; border-block-start: 0; }
  .content-diff > .fold-group:last-child > .fold { border-block-end: 0; }
  .doc-split { max-width: 1200px; }
  .diff-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-bottom: 1px solid var(--border); }
  .content-diff > .diff-pair:last-child, .content-diff > .fold-group:last-child > .diff-pair:last-child { border-bottom: 0; }
  .diff-pair > :first-child { border-inline-end: 1px solid var(--border); }
  .diff-cell { display: flex; align-items: baseline; gap: 6px; padding: 2px 8px; break-inside: avoid; }
  .content-diff > .diff-cell, .content-diff .fold-group > .diff-cell { border-bottom: 1px solid var(--border); }
  .content-diff > .diff-cell:last-child, .content-diff > .fold-group:last-child > .diff-cell:last-child { border-bottom: 0; }
  .line-no { flex: 0 0 auto; min-width: 3.5ch; color: var(--muted); text-align: end; font-variant-numeric: tabular-nums; user-select: none; }
  .line-sign { flex: 0 0 1ch; text-align: center; font-weight: 700; font-family: ui-monospace, monospace; user-select: none; }
  .line-del .line-sign { color: var(--del); }
  .line-add .line-sign { color: var(--ins); }
  .line-text { min-width: 0; flex: 1; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, monospace; }
  .diff-head { padding: 6px 10px; font-weight: 600; font-size: 13px; color: var(--muted); background: var(--surface); overflow-wrap: anywhere; }
  .line-del { background: var(--del-line); box-shadow: inset 3px 0 0 var(--del); }
  .line-add { background: var(--ins-line); box-shadow: inset 3px 0 0 var(--ins); }
  .line-gap { background: repeating-linear-gradient(45deg, transparent, transparent 5px, var(--border) 5px, var(--border) 6px); opacity: 0.45; }
  html[dir="rtl"] .line-del { box-shadow: inset -3px 0 0 var(--del); }
  html[dir="rtl"] .line-add { box-shadow: inset -3px 0 0 var(--ins); }
  html[dir="rtl"] .arrow { display: inline-block; transform: scaleX(-1); }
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
  @media screen and (max-width: 640px) {
    body { padding: 16px 10px; }
  }
  @page {
    margin: 16mm;
  }
  @media print {
    :root {
      color-scheme: light;
      --bg: #ffffff;
      --surface: #f8fafc;
      --text: #111827;
      --muted: #4b5563;
      --border: #d1d5db;
      --del: #991b1b;
      --del-bg: rgba(220, 38, 38, 0.14);
      --del-line: rgba(220, 38, 38, 0.06);
      --ins: #11612e;
      --ins-bg: rgba(21, 128, 61, 0.14);
      --ins-line: rgba(21, 128, 61, 0.06);${highlight ? `\n${SYNTAX_LIGHT_VARS.replace(/^    /gm, "      ")}` : ""}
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
    .line, .diff-pair, .fold { break-inside: avoid; }
  }${highlight ? SYNTAX_RULES_CSS + syntaxThemeCss() : ""}
</style>
</head>
<body>
<main class="doc${view === "split" ? " doc-split" : ""}">
  <header class="header">
    <div class="sides">
      <span>${aLabel}</span>
      <span class="arrow" aria-hidden="true">→</span>
      <span>${bLabel}</span>
    </div>
    <div class="meta">
      ${statsHtml}
      <span class="legend">
        <del class="deletion">${deletedLabel}</del>
        <ins class="insertion">${addedLabel}</ins>
      </span>
    </div>
    ${highlight ? syntaxThemePicker(escapeHtml(meta.labels?.theme ?? "Switch theme"), meta.syntaxTheme) : ""}
  </header>
  <article class="content${view === "redline" ? "" : " content-diff"}"${highlight ? ` data-language="${escapeHtml(highlight.language)}"` : ""}>
${view === "split" ? `<div class="diff-pair"><div class="diff-head">${aLabel}</div><div class="diff-head">${bLabel}</div></div>` : ""}
${bodyLines}
  </article>
</main>
</body>
</html>`;
}

interface PrintReport {
  window: Window;
  document: Document;
  populated: boolean;
}

export function openPrintWindow(): PrintReport | null {
  if (typeof window === "undefined") return null;
  try {
    const report = window.open("", "_blank");
    if (!report) return null;
    report.opener = null;
    return { window: report, document: report.document, populated: false };
  } catch {
    return null;
  }
}

function isOriginalPrintDocument(report: PrintReport): boolean {
  try {
    return !report.window.closed && report.window.document === report.document;
  } catch {
    return false;
  }
}

export function closeEmptyPrintWindow(report: PrintReport) {
  if (!report.populated && isOriginalPrintDocument(report)) report.window.close();
}

// A zero-sized hidden iframe can produce blank PDFs in WebKit and Firefox.
// Keep the report open for manual printing if the browser suppresses the dialog.
export async function printRedlineHtml(html: string, printTitle?: string, report = openPrintWindow()): Promise<boolean> {
  if (!report || !isOriginalPrintDocument(report)) return false;
  try {
    const doc = report.document;
    doc.open();
    doc.write(html);
    doc.close();
    report.populated = true;
    await doc.fonts.ready;
    if (!isOriginalPrintDocument(report)) return false;
    if (printTitle) doc.title = printTitle;
    report.window.focus();
    report.window.print();
    return true;
  } catch {
    return false;
  }
}
