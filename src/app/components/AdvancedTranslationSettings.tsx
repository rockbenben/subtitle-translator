"use client";

import React from "react";
import { ConfigProvider, Flex, Input, InputNumber, Row, Col, Switch, Form } from "antd";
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
          <ToggleRow label={tTranslation("useCache")} tooltip={tTranslation("useCacheTooltip")}>
            <Switch size="small" checked={useCache} onChange={setUseCache} aria-label={tTranslation("useCache")} />
          </ToggleRow>
        </Flex>
      </Section>

      {/* 2. Network / Resilience */}
      <Section noGap>
        <Form layout="vertical" component="div">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item label={tTranslation("retryCount")} tooltip={tTranslation("retryCountTooltip")} className="!mb-0">
                <InputNumber min={1} max={10} value={retryCount} onChange={(value) => setRetryCount(value ?? 3)} className="!w-full" aria-label={tTranslation("retryCount")} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={tTranslation("requestTimeoutSec")} tooltip={tTranslation("requestTimeoutSecTooltip")} className="!mb-0">
                <InputNumber min={5} max={1200} value={requestTimeoutSec} onChange={(value) => setRequestTimeoutSec(value ?? 30)} suffix="s" className="!w-full" aria-label={tTranslation("requestTimeoutSec")} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Section>

      {/* 3. Output Formatting */}
      <Section noGap>
        <Form layout="vertical">
          <Form.Item label={tTranslation("removeCharsAfterTranslation")} tooltip={tTranslation("removeCharsAfterTranslationTooltip")} className="!mb-3">
            <Input placeholder={`${t("example")}: ♪ <i> </i>`} value={removeChars} onChange={(e) => setRemoveChars(e.target.value)} allowClear aria-label={tTranslation("removeCharsAfterTranslation")} spellCheck={false} />
          </Form.Item>
          <Form.Item label={tTranslation("customExportFilename")} tooltip={tTranslation("customExportFilenameTooltip")} className="!mb-0">
            <Input disabled={lockedBatchTemplate !== undefined || undefined} value={lockedBatchTemplate ?? customFileName} placeholder="{name}.{ext}" onChange={(e) => setCustomFileName(e.target.value)} allowClear aria-label={tTranslation("customExportFilename")} spellCheck={false} />
          </Form.Item>
        </Form>
      </Section>
    </Flex>
    </ConfigProvider>
  );
};

export default AdvancedTranslationSettings;
