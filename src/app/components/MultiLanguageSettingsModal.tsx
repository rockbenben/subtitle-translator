"use client";

import PreviewTextArea from "@/app/components/PreviewTextArea";
import { useState } from "react";
import { Modal, Button, Flex, Space, App, Typography, theme } from "antd";
import { useTranslations, useLocale } from "next-intl";
import { getQwenMtLiteLanguageError, isMethodSupportedForLanguage, isQwenMtLite, languages, LANGUAGE_PRESETS, sharesTinyPack } from "@/app/lib/translation";
import { getDocUrl, isChineseLocale } from "@/app/utils/localeUtils";
import { collidesWithSource } from "@/app/utils/sourceLanguageRule";

const { Text, Link } = Typography;

// Extract valid language codes (excluding 'auto')
const validLanguageCodes = new Set(languages.filter((lang) => lang.value !== "auto").map((lang) => lang.value));

interface MultiLanguageSettingsModalProps {
  open: boolean;
  onClose: () => void;
  targetLanguages: string[];
  setTargetLanguages: (langs: string[]) => void;
  setMultiLanguageMode: (mode: boolean) => void;
  /** 当前源语言：源语言不能同时当目标（见 handleApply）。 */
  sourceLanguage: string;
  translationMethod?: string;
  translationModel?: string;
}

/**
 * Modal for batch editing multi-language settings.
 * Input format: language codes separated by comma (English/Chinese) or space.
 * Example: en,zh,ja or en zh ja or en，zh，ja
 */
const MultiLanguageSettingsModal = ({ open, onClose, targetLanguages, setTargetLanguages, setMultiLanguageMode, sourceLanguage, translationMethod, translationModel }: MultiLanguageSettingsModalProps) => {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const locale = useLocale();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const restrictToModel = translationMethod === "tinytranslate" || isQwenMtLite(translationMethod, translationModel);

  const [inputValue, setInputValue] = useState(() => (open ? targetLanguages.join(", ") : ""));

  // 打开【瞬间】播种输入框(render-time prev-state 模式,同 ApiStatusBlock /
  // TranslateFailurePanel)。同时在 useState 初始化里按 open 播种，确保被
  // `{open && <MultiLanguageSettingsModal open ... />}` 条件挂载时首帧也能拿到值。
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setInputValue(targetLanguages.join(", "));
  }

  const matchesSource = (code: string) => collidesWithSource(code, sourceLanguage) || sharesTinyPack(translationMethod, sourceLanguage, code);

  const handleApply = () => {
    // Parse input: split by comma (English/Chinese) or space
    const rawLangs = inputValue
      .replace(/，/g, ",") // Convert Chinese comma to English comma
      .split(/[\s,]+/) // Split by space or comma
      .map((lang) => lang.trim().toLowerCase())
      .filter(Boolean);

    // Empty input (nothing typed / only whitespace) → just close, don't show a
    // malformed "Unrecognized: " warning with an empty list.
    if (rawLangs.length === 0) {
      onClose();
      return;
    }

    // Partition into valid / unrecognized codes (de-duped, order-preserving).
    const uniqueLangs = [...new Set(rawLangs.filter((lang) => validLanguageCodes.has(lang)))];
    const unrecognized = [...new Set(rawLangs.filter((lang) => !validLanguageCodes.has(lang)))];

    // Nothing valid parsed out of a non-empty input — warn and keep the modal open
    // instead of silently applying an empty selection as "success".
    if (uniqueLangs.length === 0) {
      message.warning(tTranslation("unrecognizedLangCodes", { codes: unrecognized.join(", ") }));
      return;
    }

    // 源语言不能同时当目标：translateCore 遇到 source === target 直接原文短路
    // (lib/translation/pipeline.ts)。写入口（useTranslationState）会把它剔掉 ——
    // 但这里必须【先说清楚】：只输出了源语言一个码就点「应用」，若照旧报「设置已
    // 应用」，用户得到的是空目标列表 + 绿灯，下一次点翻译才见「至少选择一种目标
    // 语言」。剔掉哪一个，就得让用户看得见哪一个。判据与写入口同一份
    // (utils/sourceLanguageRule)。
    const sourceCodes = uniqueLangs.filter(matchesSource);
    const applicable = uniqueLangs.filter((lang) => !matchesSource(lang));

    if (applicable.length === 0) {
      message.warning(tTranslation("noTargetLanguage"));
      // 说清是哪些码被丢掉了 —— 只说「没有可用的目标语言」的话,用户不知道自己
      // 刚敲的码去哪儿了:是被源语言吃掉了(自己选的码,规则不让它当目标),
      // 还是压根不认(可能拼错了)。两种被丢掉的理由都值得点名。
      if (sourceCodes.length > 0) message.warning(tTranslation("ignoredSourceLangCodes", { codes: sourceCodes.join(", ") }));
      if (unrecognized.length > 0) message.warning(tTranslation("ignoredLangCodes", { codes: unrecognized.join(", ") }));
      return;
    }

    if (translationMethod === "tinytranslate") {
      const unsupported = applicable.filter((code) => !isMethodSupportedForLanguage(translationMethod, code));
      if (unsupported.length) {
        message.warning(tTranslation("unrecognizedLangCodes", { codes: unsupported.join(", ") }));
        return;
      }
    } else if (restrictToModel) {
      for (const lang of applicable) {
        const error = getQwenMtLiteLanguageError("auto", lang);
        if (error) {
          message.warning(error);
          return; // Keep both the old selection and the user's draft intact.
        }
      }
    }

    setTargetLanguages(applicable);
    setMultiLanguageMode(true); // Always enable multi-language mode

    // Some codes were dropped — apply the valid ones but flag the rest.
    if (unrecognized.length > 0) {
      message.warning(tTranslation("ignoredLangCodes", { codes: unrecognized.join(", ") }));
    }
    if (sourceCodes.length > 0) {
      message.warning(tTranslation("ignoredSourceLangCodes", { codes: sourceCodes.join(", ") }));
    }
    if (unrecognized.length === 0 && sourceCodes.length === 0) {
      message.success(tTranslation("settingsApplied"));
    }
    onClose();
  };

  // 语言代码对照表在 api.html,锚点随文档语言不同(中文页中文锚、英文页英文锚)。
  const langCodesUrl = getDocUrl(isChineseLocale(locale) ? "guide/translation/api.html#语言代码对照表" : "guide/translation/api.html#language-code-reference", locale);

  return (
    <Modal
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
          <span aria-hidden style={{ width: 7, height: 7, background: token.colorPrimary, display: "inline-block" }} />
          {tTranslation("multiLangSettingsTitle")}
        </span>
      }
      open={open}
      destroyOnHidden
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button type="primary" onClick={handleApply}>
            {t("apply")}
          </Button>
        </Space>
      }
      width={420}>
      <Space orientation="vertical" size="middle" style={{ width: "100%", marginTop: 4 }}>
        <Text type="secondary" style={{ fontSize: 13 }}>
          {tTranslation("multiLangSettingsHint")}{" "}
          <Link href={langCodesUrl} target="_blank">
            {tTranslation("viewLanguageCodes")}
          </Link>
        </Text>

        {/* Quick-pick presets — append to existing input so users can stack. */}
        <Flex gap={6} wrap>
          {LANGUAGE_PRESETS.map((p) => (
            <Button
              key={p.key}
              size="small"
              onClick={() => {
                // Merge into the textarea: parse current → union with preset → write back.
                const existing = inputValue
                  .replace(/，/g, ",")
                  .split(/[\s,]+/)
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean);
                const preset = restrictToModel && translationMethod ? p.codes.filter((code) => !matchesSource(code) && isMethodSupportedForLanguage(translationMethod, code, translationModel)) : p.codes;
                const merged = [...new Set([...existing, ...preset])];
                setInputValue(merged.join(", "));
              }}>
              {tTranslation(p.labelKey)}
            </Button>
          ))}
        </Flex>

        <PreviewTextArea
          value={inputValue}
          onEdit={setInputValue}
          placeholder="en, zh, ja, ko, de, fr, es"
          rows={3}
          style={{ fontFamily: token.fontFamilyCode, fontSize: 13 }}
          aria-label={tTranslation("multiLangSettingsTitle")}
          spellCheck={false}
        />
      </Space>
    </Modal>
  );
};

export default MultiLanguageSettingsModal;
