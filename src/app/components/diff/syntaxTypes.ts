// Pure, dependency-free syntax-highlighting token types and interval slicing
// shared by DiffPane and standalone HTML export (redline.ts).
// Keeps src/app/components/diff free of grammar/highlighter runtime dependencies
// so translation sub-repos syncing this directory stay lightweight.

export type SyntaxTokenCategory =
  | "comment"
  | "keyword"
  | "string"
  | "constant"
  | "function"
  | "type"
  | "variable"
  | "property"
  | "tag"
  | "selector"
  | "inserted"
  | "deleted";

export const SYNTAX_CLASS_SUFFIX: Record<SyntaxTokenCategory, string> = {
  comment: "cm",
  keyword: "kw",
  string: "st",
  constant: "cn",
  function: "fn",
  type: "ty",
  variable: "vr",
  property: "pr",
  tag: "tg",
  selector: "sl",
  inserted: "in",
  deleted: "dl",
};

export interface SyntaxToken {
  /** Inclusive start UTF-16 offset within the line. */
  start: number;
  /** Exclusive end UTF-16 offset within the line. */
  end: number;
  category: SyntaxTokenCategory;
}

export interface DiffHighlightLines {
  /** Normalized language identifier (e.g. "dart", "typescript"). */
  language: string;
  /** 1-based line number -> sorted, non-overlapping tokens for side A. */
  aLines: ReadonlyMap<number, readonly SyntaxToken[]>;
  /** 1-based line number -> sorted, non-overlapping tokens for side B. */
  bLines: ReadonlyMap<number, readonly SyntaxToken[]>;
}

export interface SlicedSyntaxPart {
  text: string;
  category?: SyntaxTokenCategory;
}

/**
 * Slice a line's sorted, non-overlapping syntax tokens onto a substring `[start, end)`.
 * Returns contiguous parts covering `[start, end)` so callers can wrap each part in a
 * styled span without changing character offsets or breaking diff marks.
 */
export function sliceSyntaxTokens(
  lineText: string,
  tokens: readonly SyntaxToken[] | undefined,
  start = 0,
  end = lineText.length,
): SlicedSyntaxPart[] {
  const from = Math.max(0, start);
  const to = Math.min(lineText.length, end);
  if (from >= to) return [];
  if (!tokens || tokens.length === 0) {
    return [{ text: lineText.slice(from, to) }];
  }

  // Binary search for the first token whose `end > from`.
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].end <= from) lo = mid + 1;
    else hi = mid;
  }

  const out: SlicedSyntaxPart[] = [];
  let cursor = from;
  for (let i = lo; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.start >= to) break;
    const tokStart = Math.max(tok.start, from);
    const tokEnd = Math.min(tok.end, to);
    if (tokStart > cursor) {
      out.push({ text: lineText.slice(cursor, tokStart) });
    }
    if (tokEnd > tokStart) {
      out.push({ text: lineText.slice(tokStart, tokEnd), category: tok.category });
      cursor = tokEnd;
    }
  }
  if (cursor < to) {
    out.push({ text: lineText.slice(cursor, to) });
  }
  return out;
}
