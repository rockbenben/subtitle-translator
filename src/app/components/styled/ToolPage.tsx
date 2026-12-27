"use client";

import React, { useEffect } from "react";
import { Button } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import type { ToolKey } from "@/app/lib/toolRegistry";
import ExportFolderButton from "@/app/components/ExportFolder";
import { setExportDirTool } from "@/app/utils";
import { useRecentTools } from "@/app/hooks/useToolHistory";

import "./toolPage.css";

interface ToolPageProps {
  /** Icon rendered before the title. */
  icon?: React.ReactNode;
  /** Tool key (camelCase in TOOL_REGISTRY). The H1 is read from
   *  `tools.<toolKey>.title` — single source of truth, shared with nav menu
   *  and Schema.org WebApplication.name. */
  toolKey: ToolKey;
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

const ToolPage = ({ icon, toolKey, description, guideUrl, showExportFolder, extra, children }: ToolPageProps) => {
  const t = useTranslations("common");
  const tTools = useTranslations("tools");
  const { recordVisit } = useRecentTools();

  useEffect(() => {
    setExportDirTool(toolKey);
    recordVisit(toolKey);
    return () => setExportDirTool(null);
  }, [toolKey, recordVisit]);

  return (
    <>
      <header className="tool-header">
        <div className="tool-header-row">
          <div className="tool-heading">
            {icon && <span aria-hidden className="tool-icon">{icon}</span>}
            <h1 className="font-display">{tTools(`${toolKey}.title`)}</h1>
          </div>

          <div className="tool-header-actions">
            {guideUrl && (
              <Button type="text" size="small" href={guideUrl} target="_blank" rel="noopener noreferrer" icon={<QuestionCircleOutlined aria-hidden />}>
                {t("userGuide")}
              </Button>
            )}
            {showExportFolder && <ExportFolderButton toolKey={toolKey} />}
            {extra}
          </div>
        </div>

        {description && <div className="tool-description">{description}</div>}
      </header>
      {children}
    </>
  );
};

export default ToolPage;
