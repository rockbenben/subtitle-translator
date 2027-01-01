"use client";

import { useState } from "react";
import PreviewTextArea from "@/app/components/PreviewTextArea";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT, resolveUserPrompt } from "@/app/lib/translation/config";
import { textAreaSizing } from "@/app/lib/largeTextPolicy";
import { Alert, Card, Form, Typography } from "antd";
import { useTranslations } from "next-intl";
import { useTranslationContext } from "@/app/components/TranslationContext";
import PromptPresetPicker from "@/app/components/PromptPresetPicker";
import { useIsMobile } from "@/app/hooks/useIsMobile";

const { Text } = Typography;

interface GlobalPromptsPanelProps {
  embedded?: boolean;
}

/**
 * Standalone panel for the LLM system/user prompts. Shared across all LLM
 * providers. Supports embedded mode inside the TranslationSettings tab shell.
 */
const GlobalPromptsPanel = ({ embedded = false }: GlobalPromptsPanelProps) => {
  const t = useTranslations("TranslationSettings");
  const tTranslation = useTranslations("translation");
  const isMobile = useIsMobile();
  const { systemPrompt, setSystemPrompt, userPrompt, setUserPrompt, isSubtitle } = useTranslationContext();
  // Let users clear the field and type a replacement without reinserting the default mid-edit.
  const [editing, setEditing] = useState<"system" | "user" | null>(null);
  const systemText = editing === "system" || systemPrompt.trim() ? systemPrompt : DEFAULT_SYSTEM_PROMPT;
  const userText = editing === "user" && !userPrompt.trim() ? userPrompt : resolveUserPrompt(userPrompt, isSubtitle);

  const hint = <Text type="secondary">{t("globalPromptsExtra")}</Text>;

  const formContent = (
    <>
      <PromptPresetPicker />
      <Form layout="vertical">
        <Form.Item label={t("systemPrompt")} extra={t("systemPromptExtra")} style={{ marginBottom: 12 }}>
          <PreviewTextArea
            value={systemText}
            onEdit={(value) => {
              setEditing("system");
              setSystemPrompt(value);
            }}
            onBlur={() => setEditing(null)}
            {...textAreaSizing(systemText, 2, 10)}
            aria-label={t("systemPrompt")}
          />
        </Form.Item>
        <Form.Item
          label={t("userPrompt")}
          extra={`${t("userPromptExtra")}: \${sourceLanguage} ${t("for")} ${tTranslation("sourceLanguage")}, \${targetLanguage} ${t("for")} ${tTranslation("targetLanguage")}, \${content} ${t("for")} ${t("textToTranslate")}, \${fullText} ${t("for")} ${t("fullText")}`}
          style={{ marginBottom: 0 }}>
          <PreviewTextArea
            value={userText}
            onEdit={(value) => {
              setEditing("user");
              // Undoing an edit back to the tool default must not pin it globally.
              setUserPrompt(value === resolveUserPrompt(undefined, isSubtitle) ? DEFAULT_USER_PROMPT : value);
            }}
            onBlur={() => setEditing(null)}
            {...textAreaSizing(userText, 3, 16)}
            aria-label={t("userPrompt")}
          />
        </Form.Item>
      </Form>
    </>
  );

  if (embedded) {
    return (
      <div className="flex flex-col gap-3">
        <Alert type="info" showIcon title={t("globalPromptsExtra")} />
        {formContent}
      </div>
    );
  }

  return (
    <Card
      title={t("globalPrompts")}
      extra={isMobile ? null : hint}
      styles={isMobile ? { body: { padding: 12 } } : undefined}>
      {isMobile && <div style={{ marginBottom: 12 }}>{hint}</div>}
      {formContent}
    </Card>
  );
};

export default GlobalPromptsPanel;
