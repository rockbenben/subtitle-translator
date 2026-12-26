"use client";

import React, { useImperativeHandle, useMemo, useRef, useState } from "react";
import { ColumnHeightOutlined } from "@ant-design/icons";
import { useVirtualizer } from "@tanstack/react-virtual";
import styles from "./diffPane.module.css";
import type { DiffResult, DiffRow, InlineSpan } from "./diffEngine";
import { buildDisplay } from "./displayRows";
import { rowToRedlineSegments } from "./redline";
import { sliceSyntaxTokens, type DiffHighlightLines, type SyntaxToken, type SyntaxTokenCategory } from "./syntaxTypes";

export type DiffViewMode = "split" | "unified" | "redline";

const HL_CLASS: Record<SyntaxTokenCategory, string> = {
  comment: styles.hlCm,
  keyword: styles.hlKw,
  string: styles.hlSt,
  constant: styles.hlCn,
  function: styles.hlFn,
  type: styles.hlTy,
  variable: styles.hlVr,
  property: styles.hlPr,
  tag: styles.hlTg,
  selector: styles.hlSl,
  inserted: styles.hlIn,
  deleted: styles.hlDl,
};

function renderSyntaxSlice(
  lineText: string,
  tokens: readonly SyntaxToken[] | undefined,
  start: number,
  end: number,
  fallbackText: string,
): React.ReactNode {
  if (!tokens || tokens.length === 0) return fallbackText;
  if (lineText.slice(start, end) !== fallbackText) return fallbackText;
  const parts = sliceSyntaxTokens(lineText, tokens, start, end);
  if (parts.length === 1 && !parts[0].category) return parts[0].text;
  return parts.map((part, idx) =>
    part.category ? (
      <span key={idx} className={HL_CLASS[part.category]}>
        {part.text}
      </span>
    ) : (
      <React.Fragment key={idx}>{part.text}</React.Fragment>
    ),
  );
}

function spans(
  list: InlineSpan[] | undefined,
  fallback: string | undefined,
  side: "a" | "b",
  tokens: readonly SyntaxToken[] | undefined,
) {
  const lineText = fallback ?? "";
  if (!list) return renderSyntaxSlice(lineText, tokens, 0, lineText.length, lineText);
  let offset = 0;
  return list.map((s, idx) => {
    const start = offset;
    const end = start + s.text.length;
    offset = end;
    // As in HTML exports, reserve the changed fragment for the diff marker.
    // Always keep deletion=red and addition=green semantically consistent;
    // first-difference focus is indicated by the banner, gutter arrow, and rail.
    return s.changed ? (
      <span key={idx} className={side === "a" ? styles.fragDel : styles.fragAdd}>
        {s.text}
      </span>
    ) : (
      <React.Fragment key={idx}>{renderSyntaxSlice(lineText, tokens, start, end, s.text)}</React.Fragment>
    );
  });
}

/** One side's cell within a split-view row. Shows content on its side, a hatched gap otherwise. */
function cell(row: DiffRow, side: "a" | "b", highlight: DiffHighlightLines | null | undefined) {
  const isLeft = side === "a";
  const shows = row.kind === "same" || row.kind === "mod" || (isLeft ? row.kind === "del" : row.kind === "add");
  const ln = isLeft ? row.aLine : row.bLine;
  const text = isLeft ? row.aText : row.bText;
  const spanList = isLeft ? row.aSpans : row.bSpans;
  const tokens = shows && ln !== undefined ? (isLeft ? highlight?.aLines.get(ln) : highlight?.bLines.get(ln)) : undefined;

  let cls = styles.cell;
  if (!shows) cls += ` ${styles.gap}`;
  else if (row.kind === "del") cls += ` ${styles.del}`;
  else if (row.kind === "add") cls += ` ${styles.add}`;
  else if (row.kind === "mod") cls += isLeft ? ` ${styles.modLeft}` : ` ${styles.modRight}`;
  // first-diff accent + ▶ marker lives on the left cell
  if (row.first && isLeft) cls += ` ${styles.first}`;

  return (
    <div className={cls}>
      <div className={styles.ln}>{shows ? ln : ""}</div>
      <div className={styles.tx}>{shows ? spans(spanList, text, side, tokens) : ""}</div>
    </div>
  );
}

/** Unified (inline) view: a modified row becomes a deletion line followed by an
 *  addition line; same/add/del stay single. Two line-number gutters (old | new),
 *  GitHub-style, so both numbers are readable in one column. */
function unifiedLines(
  row: DiffRow,
  active: boolean,
  isHunkStart: boolean,
  isHunkEnd: boolean,
  highlight: DiffHighlightLines | null | undefined,
): React.ReactNode {
  const line = (
    key: string,
    kind: "same" | "del" | "add",
    aLn: number | undefined,
    bLn: number | undefined,
    text: string | undefined,
    spanList: InlineSpan[] | undefined,
    side: "a" | "b",
    first: boolean,
    topEdge: boolean,
    bottomEdge: boolean,
    tokens: readonly SyntaxToken[] | undefined,
  ) => {
    let cls = styles.urow;
    if (kind === "del") cls += ` ${styles.del}`;
    else if (kind === "add") cls += ` ${styles.add}`;
    if (first) cls += ` ${styles.first}`;
    if (active) cls += ` ${styles.current}`;
    if (topEdge) cls += ` ${styles.currentTop}`;
    if (bottomEdge) cls += ` ${styles.currentBottom}`;
    return (
      <div key={key} className={cls}>
        <div className={styles.uln}>{aLn ?? ""}</div>
        <div className={styles.uln}>{bLn ?? ""}</div>
        <div className={styles.utx}>{spans(spanList, text, side, tokens)}</div>
      </div>
    );
  };

  const aTokens = row.aLine !== undefined ? highlight?.aLines.get(row.aLine) : undefined;
  const bTokens = row.bLine !== undefined ? highlight?.bLines.get(row.bLine) : undefined;

  if (row.kind === "mod") {
    return (
      <>
        {line("d", "del", row.aLine, undefined, row.aText, row.aSpans, "a", !!row.first, isHunkStart, false, aTokens)}
        {line("a", "add", undefined, row.bLine, row.bText, row.bSpans, "b", false, false, isHunkEnd, bTokens)}
      </>
    );
  }
  if (row.kind === "del") return line("d", "del", row.aLine, undefined, row.aText, row.aSpans, "a", !!row.first, isHunkStart, isHunkEnd, aTokens);
  if (row.kind === "add") return line("a", "add", undefined, row.bLine, row.bText, row.bSpans, "b", !!row.first, isHunkStart, isHunkEnd, bTokens);
  return line("s", "same", row.aLine, row.bLine, row.aText, undefined, "a", !!row.first, isHunkStart, isHunkEnd, aTokens ?? bTokens);
}

/** Word-style redline view: single flowing document with inline <del> and <ins>. */
function redlineRow(
  row: DiffRow,
  active: boolean,
  isHunkStart: boolean,
  isHunkEnd: boolean,
  ignoreCase: boolean,
  highlight: DiffHighlightLines | null | undefined,
): React.ReactNode {
  const segs = rowToRedlineSegments(row, ignoreCase);
  const hasText = segs.some((s) => s.text !== "");
  const bLineText = row.bText ?? row.aText ?? "";
  const bTokens = row.bLine !== undefined
    ? highlight?.bLines.get(row.bLine)
    : row.aLine !== undefined
      ? highlight?.aLines.get(row.aLine)
      : undefined;

  let cls = styles.rrow;
  if (highlight) cls += ` ${styles.rrowCode}`;
  if (row.kind === "del") cls += ` ${styles.rrowDel}`;
  else if (row.kind === "add") cls += ` ${styles.rrowAdd}`;
  if (row.first) cls += ` ${styles.first}`;
  if (active) cls += ` ${styles.current}`;
  if (isHunkStart) cls += ` ${styles.currentTop}`;
  if (isHunkEnd) cls += ` ${styles.currentBottom}`;

  let bPos = 0;
  return (
    <div className={cls}>
      <div className={styles.rtx}>
        {hasText ? (
          segs.map((seg, idx) => {
            if (seg.type === "del") {
              return <del key={idx} className={styles.rdel}>{seg.text}</del>;
            }
            const start = bPos;
            const end = start + seg.text.length;
            bPos = end;
            if (seg.type === "ins") {
              return <ins key={idx} className={styles.rins}>{seg.text}</ins>;
            }
            return (
              <React.Fragment key={idx}>
                {renderSyntaxSlice(bLineText, bTokens, start, end, seg.text)}
              </React.Fragment>
            );
          })
        ) : (
          <br aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

export interface DiffPaneHandle {
  /** Scroll the virtualized list to the row that starts a hunk. */
  scrollToHunk: (rowIndex: number) => void;
}

export interface DiffPaneLabels {
  sideA?: string;
  sideB?: string;
  foldHidden?: (count: number) => string;
}

interface Props {
  result: DiffResult;
  diffOnly: boolean;
  /** Unchanged context lines kept around each change when diffOnly is on. */
  context: number;
  /** Side-by-side (default), single-column inline, or Word-style redline view. */
  view: DiffViewMode;
  /** Honor ignoreCase during on-demand redline tokenization. */
  ignoreCase?: boolean;
  /** The hunk currently targeted by prev/next — its rows get a "current" highlight. */
  activeHunk?: { start: number; end: number };
  /** Index of the currently targeted hunk (for overview-ruler active tick highlight). */
  activeHunkIndex?: number;
  /** Display labels for A and B sides in the column header. */
  aLabel?: string;
  bLabel?: string;
  /** Localized labels injected by the caller so DiffPane stays namespace-agnostic. */
  labels?: DiffPaneLabels;
  /** Hide the built-in A/B column header when the caller provides its own selector bar above. */
  hideHeader?: boolean;
  /** Dock flush inside the unified Diff Studio card (no outer border/radius). */
  embedded?: boolean;
  /** Overview-ruler tick click → jump to that hunk (parent syncs the i/n counter, scroll-centers it). */
  onSelectHunk?: (hunkIndex: number) => void;
  /** Row click → make that row's block current WITHOUT scrolling (the row is already in view). */
  onPickHunk?: (hunkIndex: number) => void;
  /** Fullscreen mode: the pane flex-fills its container instead of the 72vh cap. */
  maximized?: boolean;
  /** Optional controlled set of expanded fold keys. */
  expanded?: ReadonlySet<number>;
  /** Called when a user clicks a collapsed fold marker in controlled mode. */
  onExpand?: (foldKey: number) => void;
  /** Optional pre-tokenized per-line syntax highlights for both sides. */
  highlight?: DiffHighlightLines | null;
  syntaxStyle?: Record<string, string>;
  ref?: React.Ref<DiffPaneHandle>;
}

const DiffPane = ({ result, diffOnly, context, view, ignoreCase, activeHunk, activeHunkIndex, aLabel, bLabel, labels, hideHeader, embedded, onSelectHunk, onPickHunk, maximized, expanded, onExpand, highlight, syntaxStyle, ref }: Props) => {
  // Folds the user has clicked to expand. Reset during render (React's
  // "adjust state when a prop changes" pattern) whenever the diff changes, since
  // row indices (the fold keys) no longer correspond to the previous result.
  const [localExpanded, setLocalExpanded] = useState<Set<number>>(new Set());
  const [prevResult, setPrevResult] = useState(result);
  if (prevResult !== result) {
    setPrevResult(result);
    if (!expanded) setLocalExpanded(new Set());
  }

  const activeExpanded = expanded ?? localExpanded;
  const items = useMemo(() => buildDisplay(result.rows, diffOnly, activeExpanded, context), [result.rows, diffOnly, activeExpanded, context]);

  // rows[] index → position in the (possibly folded) display list, for scroll-to
  // and for placing overview-ruler ticks against the actual scrollable content.
  const rowToItem = useMemo(() => {
    const m = new Map<number, number>();
    items.forEach((it, i) => { if (it.kind === "row" && it.index !== undefined) m.set(it.index, i); });
    return m;
  }, [items]);

  // rows[] index → the hunk it belongs to, so clicking any row in a change block
  // selects that block (mirrors prev/next and the overview ruler).
  const rowToHunk = useMemo(() => {
    const m = new Map<number, number>();
    result.hunks.forEach((h, i) => { for (let r = h.start; r <= h.end; r++) m.set(r, i); });
    return m;
  }, [result.hunks]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // React Compiler can't analyze TanStack's hook; opting this component out of
  // compilation is fine (the virtualizer manages its own memoization).
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (view === "unified" ? 50 : view === "redline" ? 34 : 25),
    overscan: 16,
  });

  useImperativeHandle(
    ref,
    () => ({
      scrollToHunk: (rowIndex: number) => {
        const i = rowToItem.get(rowIndex);
        if (i !== undefined) virtualizer.scrollToIndex(i, { align: "center" });
      },
    }),
    [rowToItem, virtualizer],
  );

  // Overview ruler ticks: each hunk mapped to its position in the displayed item
  // list (respects folding), so a tick lines up with where it scrolls to.
  const ticks = useMemo(() => {
    const n = items.length;
    if (!n) return [];
    return result.hunks.map((h, i) => {
      const startItem = rowToItem.get(h.start) ?? 0;
      const endItem = rowToItem.get(h.end) ?? startItem;
      const kind = result.rows[h.start]?.kind;
      return {
        i,
        top: (startItem / n) * 100,
        height: ((endItem - startItem + 1) / n) * 100,
        cls: kind === "add" ? styles.tickAdd : kind === "del" ? styles.tickDel : styles.tickMod,
      };
    });
  }, [items.length, result.hunks, result.rows, rowToItem]);

  const rootCls = [styles.diff, embedded && styles.diffEmbedded, maximized && styles.diffFill].filter(Boolean).join(" ");
  const hasRuler = ticks.length > 0;
  const sideA = labels?.sideA ?? "A";
  const sideB = labels?.sideB ?? "B";
  const sideAText = aLabel ? `${sideA} · ${aLabel}` : sideA;
  const sideBText = bLabel ? `${sideB} · ${bLabel}` : sideB;

  return (
    // GEOMETRY is pinned LTR while the rest of the page mirrors. Not a shortcut —
    // the row is `[gutter | code]`, and a mirrored gutter cannot render LTR code:
    // /ar measured the line numbers landing on the gutter's OUTER edge (their
    // hairline and the −/+ markers follow box-shadow/left-anchored physical rules
    // the grid columns don't carry), and a 4-space indent resolving to the right of
    // `return 1` because whitespace at an RTL line's start goes to the inline-start.
    // This pin covers the grid, the gutters and the markers ONLY. It must not reach
    // the text itself — a pinned LTR paragraph is exactly what throws an Arabic
    // line's trailing ? to the reading start and reorders a mixed CSV row's fields,
    // so each line's content direction comes from the .tx/.utx rules instead.
    <div className={rootCls} style={syntaxStyle} dir="ltr">
      {!hideHeader && (
        <div className={`${styles.diffHeader}${hasRuler ? ` ${styles.diffHeaderWithRuler}` : ""}`}>
          {view === "split" ? (
            <div className={styles.diffHeaderSplit}>
              <div className={styles.diffHeaderCell} title={sideAText}>
                <i className={styles.dotA} aria-hidden />
                <span className={styles.diffHeaderLabel}>{sideAText}</span>
              </div>
              <div className={styles.split} />
              <div className={styles.diffHeaderCell} title={sideBText}>
                <i className={styles.dotB} aria-hidden />
                <span className={styles.diffHeaderLabel}>{sideBText}</span>
              </div>
            </div>
          ) : view === "redline" ? (
            <div className={styles.diffHeaderRedline}>
              <div className={styles.diffHeaderCell}>
                <i className={styles.dotA} aria-hidden />
                <span className={styles.diffHeaderLabel} title={sideAText}>{sideAText}</span>
                <span className={styles.diffHeaderArrow} aria-hidden>→</span>
                <i className={styles.dotB} aria-hidden />
                <span className={styles.diffHeaderLabel} title={sideBText}>{sideBText}</span>
              </div>
            </div>
          ) : (
            <div className={styles.diffHeaderUnified}>
              <div className={styles.diffHeaderLn}>{sideA}</div>
              <div className={styles.diffHeaderLn}>{sideB}</div>
              <div className={styles.diffHeaderCell}>
                <i className={styles.dotA} aria-hidden />
                <span className={styles.diffHeaderLabel} title={sideAText}>{sideAText}</span>
                <span className={styles.diffHeaderArrow} aria-hidden>→</span>
                <i className={styles.dotB} aria-hidden />
                <span className={styles.diffHeaderLabel} title={sideBText}>{sideBText}</span>
              </div>
            </div>
          )}
        </div>
      )}
      <div className={styles.withRuler}>
        <div ref={scrollRef} className={styles.scroll}>
          <div className={styles.sizer} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((vi) => {
              const it = items[vi.index];
              const isActive = !!activeHunk && it.index !== undefined && it.index >= activeHunk.start && it.index <= activeHunk.end;
              const isHunkStart = isActive && it.index === activeHunk.start;
              const isHunkEnd = isActive && it.index === activeHunk.end;
              const hunkI = it.kind === "row" && it.index !== undefined ? rowToHunk.get(it.index) : undefined;
              const selectable = hunkI !== undefined;
              const splitRowCls = [
                styles.row,
                isActive && styles.current,
                isHunkStart && styles.currentTop,
                isHunkEnd && styles.currentBottom,
              ].filter(Boolean).join(" ");
              return (
                <div
                  key={vi.key}
                  data-index={vi.index}
                  ref={virtualizer.measureElement}
                  className={selectable ? `${styles.vrow} ${styles.selectable}` : styles.vrow}
                  onClick={selectable ? () => onPickHunk?.(hunkI) : undefined}
                  style={{ transform: `translateY(${vi.start}px)` }}>
                  {it.kind === "fold" ? (
                    <button
                      type="button"
                      className={styles.fold}
                      onClick={() => {
                        if (onExpand) onExpand(it.foldKey!);
                        else setLocalExpanded((prev) => new Set(prev).add(it.foldKey!));
                      }}>
                      <ColumnHeightOutlined aria-hidden />
                      <span dir="auto">{labels?.foldHidden ? labels.foldHidden(it.foldCount ?? 0) : String(it.foldCount ?? 0)}</span>
                    </button>
                  ) : view === "unified" ? (
                    unifiedLines(it.row!, isActive, isHunkStart, isHunkEnd, highlight)
                  ) : view === "redline" ? (
                    redlineRow(it.row!, isActive, isHunkStart, isHunkEnd, !!ignoreCase, highlight)
                  ) : (
                    <div className={splitRowCls}>
                      {cell(it.row!, "a", highlight)}
                      <div className={styles.split} />
                      {cell(it.row!, "b", highlight)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {ticks.length > 0 && (
          <div className={styles.ruler} aria-hidden>
            {ticks.map((tk) => (
              <div
                key={tk.i}
                className={`${styles.tick} ${tk.cls}${tk.i === activeHunkIndex ? ` ${styles.tickActive}` : ""}`}
                style={{ top: `${tk.top}%`, height: `${Math.max(tk.height, 0.8)}%` }}
                onClick={() => onSelectHunk?.(tk.i)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

DiffPane.displayName = "DiffPane";

export default DiffPane;
