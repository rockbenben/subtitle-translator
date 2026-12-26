"use client";

import type { ComponentProps } from "react";
import type { Input } from "antd";
import PreviewTextArea from "./PreviewTextArea";

/** Subset of useTextStats return value that SourceArea consumes. */
interface TextStats {
  charCount: string;
  lineCount: string;
  isTooLong: boolean;
  displayText: string;
  isEditable: boolean;
}

interface SourceAreaProps {
  /** Source text state value. */
  sourceText: string;
  documentId?: unknown;
  /** Callback that receives the new text on edit. */
  setSourceText: (value: string) => void;
  onFullPaste?: () => void;
  /** useTextStats result for the same sourceText. SourceArea auto-handles isTooLong (read-only + truncated displayText + 只读模式 hint). */
  stats: TextStats;
  placeholder?: string;
  ariaLabel?: string;
  rows?: number;
  autoSize?: ComponentProps<typeof Input.TextArea>["autoSize"];
  className?: string;
  /**
   * 翻译进行中锁住编辑。用 readOnly 而非 disabled:当前轮跑在点击那一刻的源文
   * 快照上,运行中改源会让「新源文 + 旧译文」错配着落进结果区和导出文件 ——
   * 但用户此时正需要照着源文看进度,所以留下可读可选可滚,只关掉写入。
   */
  locked?: boolean;
  /** 书写方向,语义与 ResultCard.textDirection 一致(默认 "ltr",自由文本传 "auto")。 */
  textDirection?: "ltr" | "rtl" | "auto";
  variant?: ComponentProps<typeof Input.TextArea>["variant"];
}

/**
 * Input-side mirror of ResultCard's TextArea + stats footer. When stats.isTooLong
 * triggers, the TextArea switches to displayText + readOnly; StatsFooter shows
 * 只读模式 hint alongside the char/line counters — same affordance the user
 * already sees on the result side.
 */
const SourceArea = ({ documentId, sourceText, setSourceText, onFullPaste, stats, placeholder, ariaLabel, rows = 8, autoSize, className, locked = false, textDirection = "ltr", variant = "outlined" }: SourceAreaProps) => {
  return (
    <PreviewTextArea
      documentId={documentId}
      stats={stats}
      variant={variant}
      placeholder={placeholder}
      value={sourceText}
      onEdit={setSourceText}
      onFullPaste={onFullPaste}
      rows={rows}
      autoSize={autoSize}
      allowClear
      readOnly={locked}
      dir={textDirection}
      aria-label={ariaLabel}
      className={className}
    />
  );
};

export default SourceArea;
