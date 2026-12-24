"use client";

import ClearTranslationCache from "./ClearTranslationCache";
import React, { useId } from "react";
import { ConfigProvider, Flex, Input, InputNumber, Switch, Tooltip, Form } from "antd";
import { useTranslations } from "next-intl";
import Section from "@/app/components/styled/Section";
import ToggleRow from "@/app/components/styled/ToggleRow";

interface AdvancedTranslationSettingsProps {
  // Export filename
  customFileName: string;
  lockedBatchTemplate?: string;
  setCustomFileName: (value: string) => void;
  // Remove chars
  removeChars: string;
  setRemoveChars: (value: string) => void;
  // Retry settings
  retryCount: number;
  setRetryCount: (value: number) => void;
  requestTimeoutSec: number;
  setRequestTimeoutSec: (value: number) => void;
  // Use cache
  useCache: boolean;
  setUseCache: (value: boolean) => void;
  // Single File Mode
  singleFileMode?: boolean;
  setSingleFileMode?: (value: boolean) => void;
  // Optional: custom children for component-specific settings (rendered before the common settings)
  children?: React.ReactNode;
  // 翻译进行中整块禁用(含调用方塞进来的 children)。整条翻译链跑在点击那一刻的
  // 闭包快照上,运行中改这些只会"看起来生效了"——想改,先取消(缓存即断点)。
  disabled?: boolean;
}

const AdvancedTranslationSettings: React.FC<AdvancedTranslationSettingsProps> = ({
  customFileName,
  lockedBatchTemplate,
  setCustomFileName,
  removeChars,
  setRemoveChars,
  retryCount,
  setRetryCount,
  requestTimeoutSec,
  setRequestTimeoutSec,
  useCache,
  setUseCache,
  children,
  disabled = false,
  singleFileMode,
  setSingleFileMode,
}) => {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const useCacheId = useId();
  const retryId = useId();
  const timeoutId = useId();
  const removeCharsId = useId();
  const filenameId = useId();

  return (
    // ConfigProvider componentDisabled:一点锁全(Switch/InputNumber/Input 与
    // children 里的控件都消费 DisabledContext),不用逐控件写 disabled。
    // ⚠ 若日后往里放 Segmented:antd 6 的 Segmented 不读 DisabledContext,得显式传。
    <ConfigProvider componentDisabled={disabled}>
    <Flex vertical gap="middle">
      {/* 1. General Switches */}
      <Section noGap>
        <Flex vertical gap="small">
          {children}
          {setSingleFileMode && (
            <ToggleRow label={t("singleFileMode")} tooltip={t("singleFileModeTooltip")}>
              <Switch size="small" checked={singleFileMode} onChange={setSingleFileMode} aria-label={t("singleFileMode")} />
            </ToggleRow>
          )}
          <Flex justify="space-between" align="start" gap="small">
            <Flex wrap align="center" gap="0px 6px" style={{ minInlineSize: 0 }}>
              <Tooltip title={tTranslation("useCacheTooltip")}>
                <label
                  htmlFor={useCacheId}
                  className={disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}
                  style={{ lineHeight: "24px" }}>
                  {tTranslation("useCache")}
                </label>
              </Tooltip>
              <ClearTranslationCache compact />
            </Flex>
            <Switch
              id={useCacheId}
              size="small"
              checked={useCache}
              onChange={setUseCache}
              style={{ flexShrink: 0, marginBlockStart: 4 }}
              aria-label={tTranslation("useCache")}
            />
          </Flex>
        </Flex>
      </Section>

      {/* 2. Network / Resilience */}
      <Section noGap>
        <Form layout="vertical" component="div">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, alignItems: "end" }}>
            <Form.Item
              htmlFor={retryId}
              label={<span style={{ overflowWrap: "break-word" }}>{tTranslation("retryCount")}</span>}
              tooltip={tTranslation("retryCountTooltip")}
              className="!mb-0">
              <InputNumber id={retryId} min={1} max={10} precision={0} inputMode="numeric" value={retryCount} onChange={(value) => setRetryCount(value ?? 3)} className="!w-full" aria-label={tTranslation("retryCount")} />
            </Form.Item>
            <Form.Item
              htmlFor={timeoutId}
              label={<span style={{ overflowWrap: "break-word" }}>{tTranslation("requestTimeoutSec")}</span>}
              tooltip={tTranslation("requestTimeoutSecTooltip")}
              className="!mb-0">
              <InputNumber id={timeoutId} min={5} max={1200} precision={0} inputMode="numeric" value={requestTimeoutSec} onChange={(value) => setRequestTimeoutSec(value ?? 30)} suffix="s" className="!w-full" aria-label={tTranslation("requestTimeoutSec")} />
            </Form.Item>
          </div>
        </Form>
      </Section>

      {/* 3. Output Formatting */}
      <Section noGap>
        <Form layout="vertical" component="div">
          <Form.Item htmlFor={removeCharsId} label={tTranslation("removeCharsAfterTranslation")} tooltip={tTranslation("removeCharsAfterTranslationTooltip")} className="!mb-3">
            <Input id={removeCharsId} placeholder={`${t("example")}: \u2066♪ <i> </i>\u2069`} value={removeChars} onChange={(e) => setRemoveChars(e.target.value)} allowClear aria-label={tTranslation("removeCharsAfterTranslation")} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>
          <Form.Item htmlFor={filenameId} label={tTranslation("customExportFilename")} tooltip={tTranslation("customExportFilenameTooltip")} className="!mb-0">
            <Input id={filenameId} dir="ltr" styles={{ input: { direction: "ltr" } }} disabled={lockedBatchTemplate !== undefined || undefined} value={lockedBatchTemplate ?? customFileName} placeholder="{name}.{ext}" onChange={(e) => setCustomFileName(e.target.value)} allowClear aria-label={tTranslation("customExportFilename")} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
          </Form.Item>
        </Form>
      </Section>
    </Flex>
    </ConfigProvider>
  );
};

export default AdvancedTranslationSettings;
