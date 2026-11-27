"use client";

import React, { useEffect } from "react";
import { Button, Typography } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { TOOL_REGISTRY, type ToolKey } from "@/app/lib/toolRegistry";
import ExportFolderButton from "@/app/components/ExportFolder";
import { setExportDirTool } from "@/app/utils";
import { useRecentTools } from "@/app/hooks/useToolHistory";

const { Title, Paragraph } = Typography;

interface ToolPageProps {
  /** Icon rendered before the title. */
  icon?: React.ReactNode;
  /** Tool key (camelCase in TOOL_REGISTRY). The H1 is read from
   *  `tools.<toolKey>.title` — single source of truth, shared with nav menu
   *  and Schema.org WebApplication.name. */
  toolKey: string;
  /** Already-localized description body. Falls back to nothing when unset. */
  description?: React.ReactNode;
  /** External user-guide URL. When provided, renders a "User Guide" button. */
  guideUrl?: string;
  /**
   * 是否提供「导出目录」入口。判据只有一条：这个工具一次点击会不会落多个文件
   * （批量 / 多语言 / 分割）。目录按 toolKey 分开存。
   */
  showExportFolder?: boolean;
  /** Optional extra action controls rendered on the right side of the header row. */
  extra?: React.ReactNode;
  /** Body — the actual tool surface. */
  children: React.ReactNode;
}

/**
 * Craft Studio tool-page shell with the icon, title and actions on one row, and a constrained
 * readable description so the workspace starts immediately above the fold.
 *
 * 颜色全部走 globals.css 的 CSS 变量（var(--text-*) / var(--accent-*) / var(--border-*)），
 * 避免随系统暗色模式预渲染时的水合色差。
 */
const ToolPage = ({ icon, toolKey, description, guideUrl, showExportFolder, extra, children }: ToolPageProps) => {
  const t = useTranslations("common");
  const tTools = useTranslations("tools");
  const { recordVisit } = useRecentTools();

  const isRegistered = Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, toolKey);

  useEffect(() => {
    setExportDirTool(toolKey);
    if (isRegistered) {
      recordVisit(toolKey as ToolKey);
    }
    return () => setExportDirTool(null);
  }, [toolKey, isRegistered, recordVisit]);

  return (
    <>
      <header style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 20, rowGap: 10 }}>
          <Title
            level={1}
            className="font-display"
            style={{
              fontSize: "clamp(22px, 2.5vw, 28px)",
              fontWeight: 700,
              lineHeight: 1.2,
              letterSpacing: "-0.02em",
              marginTop: 0,
              marginBottom: 0,
              display: "flex",
              alignItems: "center",
              gap: 12,
            }}>
            {icon && (
              <span
                aria-hidden
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: "var(--radius-md)",
                  background: "var(--accent-soft)",
                  border: "1px solid var(--accent-border)",
                  color: "var(--accent-text)",
                  fontSize: 18,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}>
                {icon}
              </span>
            )}
            <span>{tTools(`${toolKey}.title`)}</span>
          </Title>

          <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            {guideUrl && (
              <Button type="text" size="small" href={guideUrl} target="_blank" rel="noopener noreferrer" icon={<QuestionCircleOutlined aria-hidden />}>
                {t("userGuide")}
              </Button>
            )}
            {showExportFolder && <ExportFolderButton toolKey={toolKey} />}
            {extra}
          </div>
        </div>

        {description && (
          <Paragraph
            style={{
              marginTop: 8,
              marginBottom: 0,
              fontSize: 14,
              lineHeight: 1.6,
              color: "var(--text-secondary)",
            }}>
            {description}
          </Paragraph>
        )}
      </header>
      {children}
    </>
  );
};

export default ToolPage;
