"use client";

import { Flex, Tooltip, theme } from "antd";
import { LockOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";

/**
 * Editor-status-bar 风格的统计行,被 SourceArea 和 ResultCard 共用。
 *
 * 设计点:
 * - 整行用 mono 字体 + `font-variant-numeric: tabular-nums`,数字增长时宽度不跳动
 *   ⚠ mono 走 globals.css 的 `.font-mono`(= var(--font-mono),next/font 自托管的
 *   Fragment Mono)。这里曾手写一份不含 --font-mono 的系统栈,于是全站唯独字数/
 *   行数这一处落到系统等宽字体上,与旁边每一个 mono 元数据标签都不是同一张脸。
 * - 用 · (middle dot) 而不是 / 作分隔符 —— 排版上更克制
 * - 字色分三层:数字 colorText (主)、标签 colorTextSecondary (次)、分隔符 colorTextTertiary (faint)
 *   营造层次感而非依赖加粗
 * - 只读指示用 LockOutlined (语义准确),warning 色
 */
interface StatsFooterProps {
  charCount: string;
  lineCount: string;
  /** 只读状态(超过字符上限时由 useTextStats 标记)。true 时显示锁图标 + 提示 */
  isReadOnly?: boolean;
  action?: React.ReactNode;
  /**
   * 覆盖锁图标的悬停说明。默认是「超长只读」那条(common.readOnlyModeTooltip)。
   * 结果区用它换成「派生只读」—— 那里【永远】只读，原因不是超长，
   * 拿超长的解释去说它是错的。
   */
  readOnlyTooltip?: string;
}

const StatsFooter = ({ charCount, lineCount, isReadOnly, readOnlyTooltip, action }: StatsFooterProps) => {
  const t = useTranslations("common");
  const { token } = theme.useToken();

  return (
    <Flex justify="space-between" align="center" wrap gap={4} className="mt-2">
      <Flex wrap align="center">
        {isReadOnly && (
          <Tooltip title={readOnlyTooltip ?? t("readOnlyModeTooltip")}>
            <Flex
              align="center"
              gap={6}
              className="font-mono"
              style={{
                fontSize: token.fontSizeSM,
                color: token.colorWarning,
                letterSpacing: "0.02em",
              }}>
              <LockOutlined style={{ fontSize: token.fontSizeSM }} />
              <span>{t("readOnlyMode")}</span>
            </Flex>
          </Tooltip>
        )}
        {action}
      </Flex>
      <Flex
        align="baseline"
        gap={6}
        className="font-mono"
        style={{
          fontSize: token.fontSizeSM,
          fontVariantNumeric: "tabular-nums",
        }}>
        <span style={{ color: token.colorText, fontWeight: 500 }}>{charCount}</span>
        <span style={{ color: token.colorTextSecondary }}>{t("charLabel")}</span>
        <span style={{ color: token.colorTextTertiary, padding: "0 2px" }}>·</span>
        <span style={{ color: token.colorText, fontWeight: 500 }}>{lineCount}</span>
        <span style={{ color: token.colorTextSecondary }}>{t("lineLabel")}</span>
      </Flex>
    </Flex>
  );
};

export default StatsFooter;
