"use client";

import { useId } from "react";
import { Switch, InputNumber, Space, Flex, Typography, Tag, Tooltip, theme } from "antd";
import { BranchesOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useTranslationContext } from "@/app/components/TranslationContext";

interface ContextTranslationBlockProps {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
}

const ContextTranslationBlock = ({ enabled, onEnabledChange, disabled = false, compact = false }: ContextTranslationBlockProps) => {
  const t = useTranslations("translation");
  const tSettings = useTranslations("TranslationSettings");
  const { token } = theme.useToken();
  const { translationMethod, getSelectedConfig, handleConfigChange } = useTranslationContext();
  const contextWindowId = useId();
  const contextBatchSizeId = useId();

  const config = getSelectedConfig();

  const handleParamChange = (field: "contextWindow" | "contextBatchSize", fallback: number, value: number | null) => {
    handleConfigChange(translationMethod, field, value ?? fallback);
  };

  const hasBothParams = config?.contextWindow !== undefined && config?.contextBatchSize !== undefined;

  const renderField = ({
    id,
    label,
    max,
    value,
    fallback,
    field,
  }: {
    id: string;
    label: string;
    max: number;
    value: number;
    fallback: number;
    field: "contextWindow" | "contextBatchSize";
  }) => (
    <div key={field} style={{ minWidth: 0 }}>
      <label
        htmlFor={id}
        style={{
          display: "block",
          fontSize: compact ? 12 : token.fontSizeSM,
          lineHeight: 1.35,
          color: token.colorTextSecondary,
          marginBottom: 4,
          wordBreak: "break-word",
        }}>
        {label}
      </label>
      <InputNumber
        id={id}
        size={compact ? "small" : undefined}
        min={1}
        max={max}
        step={1}
        // precision={0}:step 只约束步进按钮,手输 3.5 照样落进 localStorage。
        // 小数会让 new Array(20.5) 抛 RangeError(且在请求已计费之后)。
        // 引擎侧 positiveInt 仍然兜底 —— 那是防历史脏值,这里是关水龙头。
        precision={0}
        value={value}
        onChange={(v) => handleParamChange(field, fallback, v)}
        disabled={disabled}
        style={{ width: "100%" }}
        aria-label={label}
      />
    </div>
  );

  const fields = (
    <>
      {config?.contextWindow !== undefined &&
        renderField({
          id: contextWindowId,
          label: tSettings("contextWindow"),
          max: 500,
          value: config.contextWindow as number,
          fallback: 100,
          field: "contextWindow",
        })}
      {config?.contextBatchSize !== undefined &&
        renderField({
          id: contextBatchSizeId,
          label: tSettings("contextBatchSize"),
          max: 50,
          value: config.contextBatchSize as number,
          fallback: 3,
          field: "contextBatchSize",
        })}
    </>
  );

  return (
    <section
      style={{
        background: enabled ? token.colorPrimaryBg : token.colorFillQuaternary,
        border: `1px solid ${enabled ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
        padding: compact ? "8px 10px" : token.paddingSM,
        marginBottom: compact ? 10 : token.marginSM,
      }}>
      <Flex component="label" className="cursor-pointer" justify="space-between" align="center" gap={8}>
        <Space size="small" wrap>
          <BranchesOutlined />
          <Typography.Text strong style={compact ? { fontSize: 13 } : undefined}>{t("contextAwareTranslation")}</Typography.Text>
          <Tag style={{ background: token.colorPrimaryBg, color: token.colorPrimary, borderColor: token.colorPrimaryBorder, margin: 0 }}>LLM</Tag>
          {compact && (
            <Tooltip title={t("contextAwareTranslationTooltip")}>
              <QuestionCircleOutlined aria-hidden style={{ color: token.colorTextTertiary, fontSize: 12 }} />
            </Tooltip>
          )}
        </Space>
        <Switch
          size={compact ? "small" : undefined}
          checked={enabled}
          onChange={onEnabledChange}
          disabled={disabled}
          style={{ flexShrink: 0 }}
          aria-label={t("contextAwareTranslation")}
        />
      </Flex>
      {!compact && (
        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM, display: "block", marginTop: token.marginXXS }}>
          {t("contextAwareTranslationTooltip")}
        </Typography.Text>
      )}

      {enabled && (
        compact ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: hasBothParams ? "repeat(auto-fit, minmax(136px, 1fr))" : "minmax(0, 1fr)",
              gap: 8,
              alignItems: "end",
              marginTop: 8,
            }}>
            {fields}
          </div>
        ) : (
          <div
            style={{
              marginTop: token.marginSM,
              paddingInlineStart: token.paddingSM,
              borderInlineStart: `2px solid ${token.colorPrimaryBorder}`,
            }}>
            <Flex vertical gap={8}>
              {fields}
            </Flex>
          </div>
        )
      )}
    </section>
  );
};

export default ContextTranslationBlock;
