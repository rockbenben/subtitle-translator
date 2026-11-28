"use client";

import { Button, Space, Input, Tooltip, Card } from "antd";
import { CopyOutlined, DownloadOutlined, SwapOutlined, ClearOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import StatsFooter from "@/app/components/StatsFooter";

const { TextArea } = Input;

/** Subset of useTextStats return value that ResultCard consumes. */
interface TextStats {
  charCount: string;
  lineCount: string;
  isTooLong: boolean;
  displayText: string;
  isEditable: boolean;
}

interface ResultCardProps {
  title?: React.ReactNode;
  /** Result content to display. If onChange is provided, this should be the state value. */
  content: string;
  /** Callback for content changes. If provided, the TextArea becomes editable. */
  onChange?: (value: string) => void;
  /**
   * Optional useTextStats result. When supplied, ResultCard auto-handles isTooLong
   * (switches to displayText + read-only + shows "只读模式" hint) and renders the
   * char/line footer from it. Without it there is no footer.
   */
  stats?: TextStats;
  /** Whether to show stats footer - defaults to true */
  showStats?: boolean;
  /** Copy button callback */
  onCopy: () => void;
  /** Optional copy node callback - when provided with `copyNodeLabel`, shows the button (used by JSON tools) */
  onCopyNode?: () => void;
  /** Label for the copy-node button. Caller-supplied so ResultCard stays namespace-agnostic. */
  copyNodeLabel?: string;
  /** Optional export callback - when provided, shows "Export" button */
  onExport?: () => void;
  /** Optional format callback - when provided, shows "Format" button (strips blank lines / trims). */
  onFormat?: () => void;
  /** Optional move-result-to-source callback - when provided, shows "Result ➔ Source" button. */
  onMoveToSource?: () => void;
  /**
   * TextArea 的书写方向,默认 `"ltr"`。判据只有一条:**这框里装的是自由文本还是结构化文本**。
   *
   * - 装自由文本的传 `"auto"`(字幕、Markdown、小说、简繁、提取出的值、批处理产物)。
   *   HTML 对 textarea 的 dir=auto 用的是 `unicode-bidi: plaintext`,**逐行**按首个强
   *   方向字符判定:字幕的时间码/序号行仍是 LTR,希伯来语/阿拉伯语正文行整行转 RTL,
   *   句尾的 ?!()「」这些中性字符才会落在句子真正的末尾 —— 默认的 "ltr" 会让它们按
   *   LTR 段落方向解析,跑到句子另一端(subtitle-translator#62)。
   * - 装结构化文本的**什么都不传**(JSON / 书签 / IMGPrompt):缩进与列对齐本身
   *   是信息,逐行 auto 会把「首个强方向字符是 RTL」的那种行整行甩到右边、缩进消失 ——
   *   实测触发点是**裸数组元素**(`"בית",` 自成一行,i18n 里很常见)与 RTL 键;
   *   `"key": "RTL 值"` 由键锚成 LTR,不受影响。
   *   ⚠ 但"甩到右边"是【对齐跟着方向走】的副作用,不是逐行判向躲不掉的代价:把对齐单独
   *   钉住就能两全(text-diff 带行号槽的 CSV 面就这么做,几何钉 ltr + 正文逐行判向,
   *   见它的 textDiff.module.css 里那条成对声明)。共享框没有要贴边的行号,所以这里
   *   仍按"结构化→不传"走 —— 别把这句读成"auto 一定会弄坏排版"。
   * - `"rtl"`:整篇定向,只有 Markdown 正文用(逐行 auto 会让以拉丁链接开头的行判成
   *   LTR,而整篇本该是 RTL)。
   *
   * 默认取 "ltr" 而不是 "auto":多数调用点装的是结构化文本,且漏传时的表现是「跟改动
   * 前一样」,而不是静默换一种排版。
   */
  textDirection?: "ltr" | "rtl" | "auto";
  rows?: number;
  className?: string;
}

/**
 * Output-side surface. Distinguished from the input side by an accent
 * indicator dot beside the title and a clear action hierarchy in the header
 * (transforms as text buttons, Copy as default, Export as solid primary).
 *
 * Callers always guard with `{result && (<ResultCard ...>)}`, so this component
 * assumes non-empty content. The translation progress / loading affordance is
 * handled by the surrounding TranslationProgressStrip.
 */
const ResultCard = ({
  title,
  content,
  onChange,
  stats,
  showStats = true,
  onCopy,
  onCopyNode,
  copyNodeLabel,
  onExport,
  onFormat,
  onMoveToSource,
  textDirection = "ltr",
  rows = 10,
  className = "",
}: ResultCardProps) => {
  const t = useTranslations("common");

  const displayTitle = title || t("result");

  const displayContent = stats?.isTooLong ? stats.displayText : content;
  const effectiveOnChange = stats && !stats.isEditable ? undefined : onChange;
  const forcedReadOnly = Boolean(onChange && stats?.isTooLong);

  return (
    <Card
      title={
        <span className="upload-source-title">
          <span className="result-card-dot" aria-hidden />
          <span>{displayTitle}</span>
        </span>
      }
      className={`result-card h-full${className ? ` ${className}` : ""}`}
      extra={
        <Space wrap size="small">
          {onFormat && (
            <Tooltip title={t("formatTooltip")}>
              <Button type="text" size="small" icon={<ClearOutlined aria-hidden />} onClick={onFormat}>
                {t("format")}
              </Button>
            </Tooltip>
          )}
          {onMoveToSource && (
            <Tooltip title={t("resultToSourceTooltip")}>
              <Button type="text" size="small" icon={<SwapOutlined aria-hidden />} onClick={onMoveToSource}>
                {t("resultToSource")}
              </Button>
            </Tooltip>
          )}
          <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={onCopy}>
            {t("copy")}
          </Button>
          {onCopyNode && copyNodeLabel && (
            <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={onCopyNode}>
              {copyNodeLabel}
            </Button>
          )}
          {onExport && (
            <Button type="primary" size="small" icon={<DownloadOutlined aria-hidden />} onClick={onExport}>
              {t("exportFile")}
            </Button>
          )}
        </Space>
      }>
      <TextArea
        variant="borderless"
        value={displayContent}
        onChange={effectiveOnChange ? (e) => effectiveOnChange(e.target.value) : undefined}
        dir={textDirection}
        rows={rows}
        readOnly={!effectiveOnChange}
        aria-label={typeof displayTitle === "string" ? displayTitle : t("result")}
      />
      {showStats && stats && <StatsFooter charCount={stats.charCount} lineCount={stats.lineCount} isReadOnly={forcedReadOnly} />}
    </Card>
  );
};

export default ResultCard;
