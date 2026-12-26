import { readDelimitedRows } from "@/app/utils/delimitedText";

// Pure, framework-free format detection + field splitting for the Text Diff tool.

export type FormatKind = "plain" | "csv" | "tsv" | "ini" | "json";

export interface FieldLocation {
  /** 0-based column index (csv/tsv only). */
  col?: number;
  /** Header column name (csv/tsv) or key name (ini). */
  name?: string;
  /** 0-based first differing char index by Unicode code point (plain/json). */
  charIndex?: number;
  /** Original "before" value (A side) for the located field. */
  before?: string;
  /** Original "after" value (B side) for the located field. */
  after?: string;
}

const DELIMITERS = [",", "\t", ";", "|"] as const;

/** Quote-aware split of one delimited line. Handles "a,b" and "" escapes. */
export function parseDelimited(line: string, delimiter: string): string[] {
  return readDelimitedRows(line, delimiter, { quoteAnywhere: true }).next().value?.cells ?? [""];
}

const SAMPLE_SIZE = 20;
const MIN_COVERAGE = 0.6;

interface Candidate {
  delimiter: string;
  records: number;
  supported: number;
  consistent: number;
  width: number;
}

// Evaluate each possible column count as a layout. Only the first record
// can define optional trailing columns. Otherwise require an exact width.
function scoreDelimiter(lines: string[], delimiter: string): Candidate | null {
  const layouts = new Map<number, { count: number; hasFields: boolean }>();
  let headerWidth = 0;
  let compatible = 0;
  let records = 0;
  let hasData = false;
  for (const line of lines) {
    // A separator-only line can be a record of empty cells, even for TSV.
    const present = line.includes(delimiter);
    if (!present && !line.trim()) continue;
    if (present && line.trim()) hasData = true;
    const cells = present ? parseDelimited(line, delimiter) : [line];
    const width = cells.length;
    if (!records) headerWidth = width;
    if (width > 1) {
      if (width <= headerWidth) compatible++;
      const layout = layouts.get(width) ?? { count: 0, hasFields: false };
      layout.count++;
      // A repeated trailing punctuation mark alone is weak evidence.
      layout.hasFields ||= width > 2 || !cells[0].trim() || !!cells[1].trim();
      layouts.set(width, layout);
    }
    if (++records === SAMPLE_SIZE) break;
  }
  if (!hasData) return null;

  let best: Candidate | null = null;
  for (const [width, { count, hasFields }] of layouts) {
    const supported = width === headerWidth ? compatible : count;
    const candidate = { delimiter, records, supported: hasFields ? supported : 0, consistent: count, width };
    if (!best || compareScores(candidate, best) > 0) best = candidate;
  }
  return best;
}

function compareScores(a: Candidate, b: Candidate): number {
  return a.supported - b.supported || a.consistent - b.consistent || a.width - b.width;
}

// Both modes rank the same candidates. Only auto detection needs enough
// evidence to opt into table mode. Explicit CSV keeps a deterministic choice.
export function guessDelimiter(lines: string[], modeHint: "detect" | "csv" = "csv"): string | null {
  const candidates = DELIMITERS.map((d) => scoreDelimiter(lines, d))
    .filter((candidate) => candidate !== null)
    .sort((a, b) => compareScores(b, a));
  const [best, second] = candidates;
  if (!best) return null;
  if (modeHint === "detect" && (best.supported / best.records < MIN_COVERAGE || (second && compareScores(best, second) === 0))) {
    return null;
  }
  return best.delimiter;
}

// NOTE: no `\s*` before `[=:]` — `[^=:...]*` already consumes spaces, and adding a
// second whitespace quantifier there makes the regex backtrack O(n^2) on long
// whitespace runs (a line with no '='/':'). Keep the classes non-overlapping.
// Reject code comments (// or /*), keys containing code punctuation, and lines
// ending with statement/block punctuation ({, ;, ,) so TS/JS/CSS/Dart aren't
// misclassified as INI.
const KV_RE = /^[^#;\s=:{}(),;"'<>[\]][^=:{}(),;"'<>[\]]*[=:]\s*.*$/;

function isIniKvLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) return false;
  if (!KV_RE.test(trimmed)) return false;
  const last = trimmed[trimmed.length - 1];
  return last !== "{" && last !== ";" && last !== ",";
}

export interface InputFormat {
  format: FormatKind;
  delimiter?: string;
}

export interface ComparisonOptions {
  ignoreWhitespace?: boolean;
  ignoreCase?: boolean;
}

export function comparisonLine(text: string, options: ComparisonOptions) {
  const value = options.ignoreWhitespace ? text.trim() : text;
  return options.ignoreCase ? value.toLowerCase() : value;
}

// The same normalized prefix can occupy different lengths on each side
// (indentation or a lowercase expansion such as İ → i + combining dot).
export function firstChangeOffsets(a: string, b: string, options: ComparisonOptions) {
  const left = comparisonLine(a, options);
  const right = comparisonLine(b, options);
  let offset = 0;
  while (offset < left.length && left.codePointAt(offset) === right.codePointAt(offset)) {
    offset += left.codePointAt(offset)! > 0xffff ? 2 : 1;
  }
  function originalOffset(text: string, normalized: string) {
    const start = options.ignoreWhitespace ? text.length - text.trimStart().length : 0;
    const value = options.ignoreWhitespace ? text.trim() : text;
    if (value.length === normalized.length) return start + offset;
    let remaining = offset;
    let index = start;
    for (const char of value) {
      remaining -= char.toLowerCase().length;
      if (remaining < 0) break;
      index += char.length;
    }
    return index;
  }
  return [originalOffset(a, left), originalOffset(b, right)] as const;
}

/** Preserve the detected separator for the diff engine. Explicit formats skip sniffing. */
export function resolveFormat(filename: string | null, text: string, override: FormatKind | "auto" = "auto"): InputFormat {
  if (override !== "auto") return { format: override };
  const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "csv" || ext === "tsv" || ext === "json") return { format: ext };
  if (ext === "ini" || ext === "conf" || ext === "properties") return { format: "ini" };

  if (ext === "html" || ext === "htm") return { format: "plain" };

  const trimmed = text.trimStart();
  if (!trimmed) return { format: "plain" };
  // Structured JSON takes precedence over punctuation-based table detection.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(text);
      return { format: "json" };
    } catch {
      // Continue with table and key-value detection.
    }
  }

  const lines = text.split(/\r\n?|\n/);
  const delimiter = guessDelimiter(lines, "detect");
  if (delimiter) return { format: delimiter === "\t" ? "tsv" : "csv", delimiter };

  const nonEmpty = lines.filter((line) => line.trim() !== "");
  const kvCount = nonEmpty.filter(isIniKvLine).length;
  if (kvCount / nonEmpty.length > 0.6) return { format: "ini" };

  try {
    JSON.parse(text);
    return { format: "json" };
  } catch {
    return { format: "plain" };
  }
}

export function detectFormat(filename: string | null, text: string): FormatKind {
  return resolveFormat(filename, text).format;
}

/** Parse "key = value" / "key: value"; returns null for non-kv lines. */
function parseIniLine(line: string): { key: string; value: string } | null {
  // No `\s*` before `[=:]` (see KV_RE note): the lazy `[^=:]*?` already covers
  // trailing spaces, which `.trim()` strips from the key. Avoids O(n^2) backtracking.
  const m = line.match(/^\s*([^#;=:][^=:]*?)[=:]\s*(.*)$/);
  if (!m) return null;
  return { key: m[1].trim(), value: m[2] };
}

/** Locate the first differing field between two changed lines, per format. */
export function locateFirstField(
  format: FormatKind,
  aLine: string,
  bLine: string,
  ctx: ComparisonOptions & { header?: string[]; delimiter?: string },
): FieldLocation {
  if (format === "csv" || format === "tsv") {
    const delim = ctx.delimiter ?? (format === "tsv" ? "\t" : ",");
    // Keep leading/trailing empty TSV columns and whitespace inside quoted fields.
    const a = parseDelimited(aLine, delim);
    const b = parseDelimited(bLine, delim);
    const comparable = (cells: string[], line: string, index: number) => {
      let value = cells[index];
      if (value === undefined) return undefined;
      if (ctx.ignoreWhitespace && index === 0 && /^\s/.test(line)) value = value.trimStart();
      if (ctx.ignoreWhitespace && index === cells.length - 1 && /\s$/.test(line)) value = value.trimEnd();
      return ctx.ignoreCase ? value.toLowerCase() : value;
    };
    const max = Math.max(a.length, b.length);
    for (let i = 0; i < max; i++) {
      if (a[i] !== b[i] && comparable(a, aLine, i) !== comparable(b, bLine, i)) {
        return { col: i, name: ctx.header?.[i], before: a[i] ?? "", after: b[i] ?? "" };
      }
    }
    return { before: aLine, after: bLine };
  }

  if (format === "ini") {
    const a = parseIniLine(aLine);
    const b = parseIniLine(bLine);
    if (a && b && comparisonLine(a.key, ctx) === comparisonLine(b.key, ctx)) {
      return { name: a.key, before: a.value, after: b.value };
    }
    // key itself changed or unparseable — fall through to char diff
  }

  // plain / json / ini-fallback: first differing code point
  const [, end] = firstChangeOffsets(aLine, bLine, ctx);
  let charIndex = 0;
  for (let offset = 0; offset < end;) {
    offset += bLine.codePointAt(offset)! > 0xffff ? 2 : 1;
    charIndex++;
  }
  return { charIndex: aLine === bLine ? 0 : charIndex, before: aLine, after: bLine };
}
