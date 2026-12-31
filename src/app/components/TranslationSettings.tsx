"use client";

import PreviewTextArea from "@/app/components/PreviewTextArea";
import { textAreaSizing } from "@/app/lib/largeTextPolicy";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ComponentRef, type KeyboardEvent, type ReactNode } from "react";
import {
  App,
  AutoComplete,
  Button,
  Collapse,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import {
  ControlOutlined,
  DeleteOutlined,
  InfoCircleOutlined,
  LockOutlined,
  PlusOutlined,
  SaveOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  TRANSLATION_PROVIDERS,
  LLM_MODELS,
  URL_IS_PRIMARY_CRED,
  getConfigStatus,
  isApiKeyOptional,
  testTranslationWithTimeout,
  getDefaultConfig,
  getThinkingControl,
  hasFixedTemperature,
  getProviderEndpoints,
  getProviderModels,
  classifyEndpointUrl,
  migrateConfig,
  getVisibleCategorizedOptions,
  wireUrlNormalizer,
  relayWouldServe,
  isPrivateRelayTarget,
  LLM_RELAY_BASE,
  isValidRelayBase,
} from "@/app/lib/translation";
import type { ThinkingDirective } from "@/app/lib/translation/types";
import { getLocalModelListUrl, readLocalModels, type LocalModelListResult } from "@/app/lib/translation/localModels";
import ClearTranslationCache from "./ClearTranslationCache";
import { useTranslationContext } from "@/app/components/TranslationContext";
import { DEFAULT_PROMPT_PRESET_ID } from "@/app/hooks/usePromptPresets";
import { describeError } from "@/app/utils";
import { useTranslations } from "next-intl";
import GlobalPromptsPanel from "@/app/components/GlobalPromptsPanel";
import { TinyModelManager } from "@/app/components/TinyModels";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { useShowHiddenProviders } from "@/app/hooks/translation/useShowHiddenProviders";
import styles from "./translationSettings.module.css";

const { Text, Link } = Typography;
const { CheckableTag } = Tag;

type ThinkingControl = NonNullable<ReturnType<typeof getThinkingControl>>;

function ThinkingField({ thinking, onChange }: { thinking: ThinkingControl; onChange: (stored?: ThinkingDirective) => void }) {
  const t = useTranslations("TranslationSettings");
  const hintId = useId();
  const fieldRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  const canSegment = thinking.options.length >= 2 && thinking.options.length <= 4;

  useEffect(() => {
    const field = fieldRef.current;
    const probe = probeRef.current;
    if (!canSegment || !field || !probe || typeof ResizeObserver === "undefined") return;
    // Measure the same Ant Design control without letting its intrinsic width
    // stretch the grid. Font, locale, and container changes all affect fit.
    const measure = () => {
      const needed = probe.getBoundingClientRect().width;
      setFits(needed > 0 && needed <= field.getBoundingClientRect().width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [canSegment]);

  const hasMin = thinking.off === "minimum" || thinking.off === "between_tools";
  const hasAuto = thinking.options.some((option) => option.value === "auto");
  const label = t("reasoningEffort");
  const props = {
    value: thinking.value,
    options: thinking.options,
    onChange: (value: ThinkingDirective) => onChange(thinking.options.find((option) => option.value === value)?.stored),
    "aria-label": label,
    "aria-describedby": hasMin || hasAuto ? hintId : undefined,
  };
  return (
    <Form.Item label={label} className="!mb-0">
      <div className={styles.thinkingField} ref={fieldRef}>
        {canSegment && (
          <div className={styles.thinkingProbe} aria-hidden="true" inert>
            <div className={styles.thinkingProbeContent} ref={probeRef}>
              <Segmented options={thinking.options} value={thinking.value} />
            </div>
          </div>
        )}
        {/* Keyboard selection is handled by the native radios, not their wrapper. */}
        {canSegment && fits ? <Segmented {...props} tabIndex={-1} /> : <Select {...props} className="!w-full" />}
        {(hasMin || hasAuto) && (
          <div className={styles.thinkingHelp} id={hintId}>
            {hasMin && <div>{t("reasoningMinHint")}</div>}
            {hasAuto && <div>{t("reasoningAutoHint")}</div>}
          </div>
        )}
      </div>
    </Form.Item>
  );
}

interface ServiceSettingsFormProps {
  service: string;
  topBarLeft?: ReactNode;
}

const ServiceSettingsForm = ({ service, topBarLeft }: ServiceSettingsFormProps) => {
  const privacyId = useId();
  const tCommon = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const t = useTranslations("TranslationSettings");
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const {
    translationConfigs,
    handleConfigChange,
    resetTranslationConfig,
    systemPrompt,
    userPrompt,
    loadPromptPreset,
    llmPresets,
    activeLlmPresetId,
    saveLlmPreset,
    loadLlmPreset,
    deleteLlmPreset,
    updateLlmPreset,
    requestTimeoutSec,
    relayBase,
    setRelayBase,
  } = useTranslationContext();

  const [testingService, setTestingService] = useState<string | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [callParamsOpen, setCallParamsOpen] = useState(false);

  const currentService = TRANSLATION_PROVIDERS.find((s) => s.value === service);
  const isLLMModel = LLM_MODELS.includes(service);

  const defaultConfig = getDefaultConfig(service);
  const config = migrateConfig(translationConfigs?.[service], defaultConfig);
  const modelListUrl = ["llm", "translategemma", "milmmt"].includes(service) ? getLocalModelListUrl(config?.url) : undefined;
  const modelListKey = config?.apiKey?.trim();
  const modelListRequest = useRef<AbortController | null>(null);
  const modelInput = useRef<ComponentRef<typeof AutoComplete>>(null);
  const [modelList, setModelList] = useState<{ url: string; key?: string; result: LocalModelListResult | { status: "loading" } }>();
  const [modelOpen, setModelOpen] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  // Ignore stale responses/options after an address or credential change.
  useEffect(() => () => {
    modelListRequest.current?.abort();
    setModelList(undefined);
  }, [modelListUrl, modelListKey]);
  const localModels = modelList?.url === modelListUrl && modelList?.key === modelListKey ? modelList?.result : undefined;
  const loadLocalModels = async () => {
    if (!modelListUrl || !config?.url) return;
    modelListRequest.current?.abort();
    const request = new AbortController();
    modelListRequest.current = request;
    const source = { url: modelListUrl, key: modelListKey };
    setModelList({ ...source, result: { status: "loading" } });
    const result = await readLocalModels(config.url, modelListKey, request.signal);
    if (request.signal.aborted) return;
    setModelList({ ...source, result });
    if (result.status === "ready") {
      setShowAllModels(true);
      setModelOpen(true);
      modelInput.current?.focus();
    }
  };
  const [preferredEndpoint, setPreferredEndpoint] = useState<{ url: string; label: string }>();
  const endpoints = getProviderEndpoints(service);
  const endpointClass = classifyEndpointUrl(service, config?.url);
  // Azure OpenAI uses a resource-specific hostname supplied by the user.
  const showProviderResources = endpointClass.kind !== "custom" || service === "azureopenai";
  const matchingEndpoints = endpoints?.filter((ep) => ep.url === endpointClass.url) ?? [];
  // A saved address by itself cannot tell which product uses a shared port.
  const activeEndpoint = matchingEndpoints.length === 1 ? matchingEndpoints[0]
    : matchingEndpoints.find((ep) => ep.url === preferredEndpoint?.url && ep.label === preferredEndpoint?.label);
  const docCandidates = (activeEndpoint ? [activeEndpoint] : matchingEndpoints).flatMap((ep) =>
    ep.docs ? [{ url: ep.docs, name: matchingEndpoints.length > 1 ? ep.label : "" }] : [],
  );
  const docs = docCandidates.length ? docCandidates
    : showProviderResources && currentService?.docs ? [{ url: currentService.docs, name: "" }] : [];
  const apiKeyUrl = showProviderResources ? activeEndpoint?.apiKeyUrl ?? currentService?.apiKeyUrl : undefined;
  const relayWouldRoute = relayWouldServe(service, { url: config?.url as string | undefined, relayBase });
  const relayExtra = relayWouldRoute ? t("useRelayTooltip") : isPrivateRelayTarget(service, config?.url as string | undefined) ? t("useRelayLocalOnly") : t("useRelayCustomUrl");
  const relayBaseInvalid = relayBase.trim() !== "" && !isValidRelayBase(relayBase);

  const currentModel = config?.model ?? "";
  const thinking = getThinkingControl(service, config);
  const setThinkingDirective = (stored?: ThinkingDirective) => {
    const next = { ...config?.thinkingEffort };
    if (stored === undefined) delete next[currentModel];
    else next[currentModel] = stored;
    handleConfigChange(service, "thinkingEffort", next);
  };
  const showTemperature = config?.temperature !== undefined && !hasFixedTemperature(service, currentModel, config.url);

  const llmPresetIsEmpty = llmPresets.length === 0;
  const apiKeyLabel = `${currentService?.label} ${tTranslation("apiKey")}`;
  const llmPresetPlaceholder = llmPresetIsEmpty ? t("presetEmptyHint") : tCommon("selectPreset");

  const handleSavePreset = () => {
    if (!presetName.trim()) {
      message.error(t("presetNameRequired"));
      return;
    }
    saveLlmPreset(presetName.trim());
    setPresetModalOpen(false);
    message.success(t("presetSaved"));
  };

  const handleResetToDefault = () => {
    setPreferredEndpoint(undefined);
    resetTranslationConfig(service);
    if (isLLMModel) loadPromptPreset(DEFAULT_PROMPT_PRESET_ID);
    if (service === "llm") loadLlmPreset("");
    message.success(t("resetConfigSuccess"));
  };

  const handleTestConfig = async () => {
    if (!config) {
      message.error(t("testConfigFail"));
      return;
    }

    if (config.apiKey !== undefined && !isApiKeyOptional(service) && !`${config.apiKey}`.trim()) {
      message.error(tTranslation("enterApiKey"));
      return;
    }

    if (config.url !== undefined) {
      const urlValue = `${config.url ?? ""}`.trim();
      if (!urlValue && (URL_IS_PRIMARY_CRED.has(service) || service === "azureopenai")) {
        message.error(tTranslation("enterApiUrl"));
        return;
      }
    }

    try {
      setTestingService(service);
      const { error: testError, timedOut } = await testTranslationWithTimeout(
        service,
        { ...config, relayBase },
        requestTimeoutSec,
        isLLMModel ? systemPrompt : undefined,
        isLLMModel ? userPrompt : undefined,
      );
      if (!testError) {
        message.success(`${currentService?.label || service} - ${t("testConfigSuccess")}`);
      } else {
        message.error(`${t("testConfigFail")}: ${timedOut ? tTranslation("translationTimeout") : describeError(testError, tTranslation)}`, 10);
      }
    } catch (error) {
      console.error("Test config failed", error);
      message.error(error instanceof Error && error.message ? `${t("testConfigFail")}: ${error.message}` : t("testConfigFail"), 10);
    } finally {
      setTestingService(null);
    }
  };

  const getUrlPlaceholder = (serviceValue: string) => {
    switch (serviceValue) {
      case "llm":
      case "translategemma":
      case "milmmt":
        return `${tCommon("example")}: http://127.0.0.1:1234/v1/chat/completions`;
      case "nvidia":
        return `${tCommon("example")}: https://integrate.api.nvidia.com/v1/chat/completions`;
      case "azureopenai":
        return `${tCommon("example")}: https://your-resource-name.openai.azure.com`;
      case "qwenMt":
        return `${tCommon("example")}: https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`;
      case "deepl":
        return `${tCommon("example")}: https://api-translate.aishort.top/api/deepl`;
      case "deeplx":
        return `${tCommon("example")}: http://192.168.2.3:32770/translate`;
      default:
        return `${tCommon("example")}: https://your-proxy.example.com`;
    }
  };

  const llmPresetSelect = (
    <Select
      style={{ flex: 1, minWidth: 0 }}
      placeholder={llmPresetPlaceholder}
      value={activeLlmPresetId || undefined}
      onChange={(value) => {
        setPreferredEndpoint(undefined);
        loadLlmPreset(value);
      }}
      allowClear
      onClear={() => {
        setPreferredEndpoint(undefined);
        loadLlmPreset("");
      }}
      options={llmPresets.map((p) => ({ label: p.name, value: p.id }))}
    />
  );

  const llmPresetButtons = (
    <Fragment>
      <Tooltip title={t("presetUpdate")}>
        <Button
          type="text"
          icon={<SaveOutlined aria-hidden />}
          disabled={!activeLlmPresetId}
          aria-label={t("presetUpdate")}
          onClick={() => {
            if (!activeLlmPresetId) return;
            updateLlmPreset(activeLlmPresetId);
            message.success(t("presetUpdated"));
          }}
        />
      </Tooltip>
      <Tooltip title={t("presetSave")}>
        <Button
          type="text"
          icon={<PlusOutlined aria-hidden />}
          aria-label={t("presetSave")}
          onClick={() => {
            setPresetName("");
            setPresetModalOpen(true);
          }}
        />
      </Tooltip>
      <Popconfirm
        title={t("presetDeleteConfirm")}
        onConfirm={() => {
          if (activeLlmPresetId) {
            deleteLlmPreset(activeLlmPresetId);
            message.success(t("presetDeleted"));
          }
        }}
        disabled={!activeLlmPresetId}>
        <Tooltip title={t("presetDelete")}>
          <Button type="text" danger icon={<DeleteOutlined aria-hidden />} disabled={!activeLlmPresetId} aria-label={t("presetDelete")} />
        </Tooltip>
      </Popconfirm>
    </Fragment>
  );

  const hasCredentialsSection =
    config?.url !== undefined ||
    config?.apiKey !== undefined ||
    config?.region !== undefined ||
    config?.folderId !== undefined ||
    config?.useRelay !== undefined;

  const hasModelParamsGrid =
    showTemperature ||
    (isLLMModel && config?.maxTokens !== undefined) ||
    Boolean(thinking && thinking.options.length > 1);

  const hasModelSection =
    config?.model !== undefined ||
    hasModelParamsGrid ||
    config?.domains !== undefined ||
    config?.sendSystemPrompt !== undefined;

  const hasCallParams =
    config?.chunkSize !== undefined ||
    config?.batchSize !== undefined ||
    (isLLMModel && config?.contextWindow !== undefined) ||
    (isLLMModel && config?.contextBatchSize !== undefined) ||
    config?.delayTime !== undefined;

  const callParamsSummary = [
    config?.chunkSize !== undefined ? `chunk ${config.chunkSize}` : null,
    config?.batchSize !== undefined ? `batch ${config.batchSize}` : null,
    isLLMModel && config?.contextWindow !== undefined ? `ctx ${config.contextWindow}` : null,
    config?.delayTime !== undefined ? `${config.delayTime}ms` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <div className={styles.detailTopBar}>
        {topBarLeft}
        <div className={styles.detailTopActions}>
          <Button size="small" type="text" onClick={handleResetToDefault}>
            {tCommon("resetDefaults")}
          </Button>
          <Tooltip title={t("testConfigTooltip")}>
            <Button
              type="primary"
              size="small"
              icon={<ThunderboltOutlined aria-hidden />}
              loading={testingService === service}
              onClick={handleTestConfig}>
              {t("testConfig")}
            </Button>
          </Tooltip>
        </div>
      </div>

      <div className={styles.detailBody}>
        <div className={styles.serviceBanner}>
          <span className={styles.serviceTitle}>{currentService?.label}</span>
          {docs.map(({ url, name }) => (
            <Link key={url} underline href={url} target="_blank" rel="noreferrer">
              {name ? `${name} · API ${t("docs")}` : `API ${t("docs")}`}
            </Link>
          ))}
        </div>

        {service === "llm" && (
          <Text type="secondary" style={{ display: "block", fontSize: 13 }}>
            <InfoCircleOutlined style={{ marginInlineEnd: 6 }} />
            {t("customApiHelp")}
          </Text>
        )}

        {(service === "opencodeZen" || service === "opencodeGo") && (
          <Text type="secondary" style={{ display: "block", fontSize: 13 }}>
            <InfoCircleOutlined style={{ marginInlineEnd: 6 }} />
            {t(service === "opencodeZen" ? "opencodeConsoleHelp" : "opencodeGoHelp")}
          </Text>
        )}

        {service === "llm" && (
          <div>
            <Flex align="center" gap={6} style={{ width: "100%" }}>
              {llmPresetSelect}
              <Flex align="center" gap={4} style={{ flexShrink: 0 }}>
                {llmPresetButtons}
              </Flex>
            </Flex>
            <Modal title={t("presetSave")} open={presetModalOpen} onOk={handleSavePreset} onCancel={() => setPresetModalOpen(false)} width={isMobile ? "90vw" : undefined}>
              <Input
                placeholder={t("presetNamePlaceholder")}
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onPressEnter={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  handleSavePreset();
                }}
                autoFocus
              />
            </Modal>
          </div>
        )}

        {hasCredentialsSection && (
          <section className={styles.formSection}>
            <span className={styles.sectionTitle}>{t("credentialsGroup")}</span>
            <Form layout="vertical">
              {config?.url !== undefined && (
                <Form.Item
                  label={t("url")}
                  extra={
                    URL_IS_PRIMARY_CRED.has(service)
                      ? t("urlExtra")
                      : service === "azureopenai"
                        ? undefined
                        : service === "deeplx"
                          ? t("deeplxUrlExtra")
                          : t("urlOptionalExtra")
                  }
                  required={URL_IS_PRIMARY_CRED.has(service) || service === "azureopenai"}>
                  <Flex vertical gap={8} style={{ width: "100%" }}>
                    {(() => {
                      if (!endpoints || (endpoints.length < 2 && !URL_IS_PRIMARY_CRED.has(service))) return null;
                      return (
                        <Space wrap size={[4, 8]}>
                          {endpoints.map((ep) => {
                            const isActive = activeEndpoint === ep;
                            const pickEndpoint = () => {
                              setPreferredEndpoint({ url: ep.url, label: ep.label });
                              const nextUrl = !URL_IS_PRIMARY_CRED.has(service) && classifyEndpointUrl(service, ep.url).kind === "default" ? "" : ep.url;
                              handleConfigChange(service, "url", nextUrl);
                            };
                            return (
                              <Tag
                                key={JSON.stringify([ep.url, ep.label])}
                                data-endpoint-chip="true"
                                role="button"
                                tabIndex={0}
                                aria-pressed={isActive}
                                style={{
                                  cursor: "pointer",
                                  margin: 0,
                                  ...(isActive
                                    ? {
                                        background: token.colorPrimaryBg,
                                        color: token.colorPrimary,
                                        borderColor: token.colorPrimaryBorder,
                                      }
                                    : {}),
                                }}
                                onClick={pickEndpoint}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    pickEndpoint();
                                  }
                                }}>
                                {ep.label}
                              </Tag>
                            );
                          })}
                        </Space>
                      );
                    })()}
                    <Input
                      placeholder={getUrlPlaceholder(service)}
                      value={config?.url}
                      onChange={(e) => {
                        setPreferredEndpoint(undefined);
                        handleConfigChange(service, "url", e.target.value);
                      }}
                      onBlur={(e) => {
                        if ((e.relatedTarget as HTMLElement | null)?.dataset?.endpointChip) return;
                        const value = e.target.value.trim();
                        if (value) {
                          const normalized = wireUrlNormalizer(service)(value);
                          if (normalized !== value) {
                            handleConfigChange(service, "url", normalized);
                            message.info(t("urlAutoCompleted"));
                          }
                        }
                      }}
                      aria-label={t("url")}
                      spellCheck={false}
                    />
                  </Flex>
                </Form.Item>
              )}

              {config?.apiKey !== undefined && (
                <Form.Item
                  label={
                    <Flex wrap align="baseline" gap={8}>
                      <span>{apiKeyLabel}</span>
                      {apiKeyUrl && <Link underline href={apiKeyUrl} target="_blank" rel="noreferrer">{tTranslation("getApiKey")}</Link>}
                    </Flex>
                  }
                  required={!isApiKeyOptional(service)}
                  extra={
                    <span style={{ display: "inline-flex", alignItems: "flex-start", gap: 6 }}>
                      <LockOutlined aria-hidden style={{ marginTop: "0.25em", flexShrink: 0 }} />
                      <span id={privacyId}>{tTranslation("apiKeyPrivacy")}</span>
                    </span>
                  }>
                  <Input.Password
                    autoComplete="off"
                    placeholder={`${tTranslation("enter")} ${apiKeyLabel}`}
                    value={config.apiKey as string | undefined}
                    onChange={(e) => handleConfigChange(service, "apiKey", e.target.value)}
                    aria-label={apiKeyLabel}
                    aria-describedby={privacyId}
                  />
                </Form.Item>
              )}

              {config?.region !== undefined && (
                <Form.Item label="Azure Region" required>
                  <Input
                    placeholder={`${tTranslation("enter")} Azure API Region`}
                    value={config?.region as string | undefined}
                    onChange={(e) => handleConfigChange(service, "region", e.target.value)}
                    aria-label="Azure Region"
                    spellCheck={false}
                  />
                </Form.Item>
              )}

              {config?.folderId !== undefined && (
                <Form.Item label="Yandex Folder ID" required extra={`${tCommon("example")}: b1g8a2b3c4d5e6f7g8h9`}>
                  <Input
                    placeholder={`${tTranslation("enter")} Yandex Cloud Folder ID`}
                    value={config?.folderId as string | undefined}
                    onChange={(e) => handleConfigChange(service, "folderId", e.target.value)}
                    aria-label="Yandex Folder ID"
                    spellCheck={false}
                  />
                </Form.Item>
              )}

              {config?.useRelay !== undefined && (
                <Form.Item
                  label={t("useRelay")}
                  htmlFor={`${service}-useRelay`}
                  extra={relayExtra}
                  style={{ marginBottom: config.useRelay ? 16 : 0 }}>
                  <Switch
                    id={`${service}-useRelay`}
                    checked={config.useRelay as boolean | undefined}
                    onChange={(checked) => handleConfigChange(service, "useRelay", checked)}
                    aria-label={t("useRelay")}
                  />
                </Form.Item>
              )}

              {config?.useRelay === true && (
                <Form.Item
                  label={t("relayBase")}
                  extra={relayBaseInvalid ? t("relayBaseInvalid") : t("relayBaseExtra")}
                  validateStatus={relayBaseInvalid ? "error" : undefined}
                  style={{ marginBottom: 0 }}>
                  <Input
                    value={relayBase}
                    onChange={(e) => setRelayBase(e.target.value)}
                    placeholder={LLM_RELAY_BASE}
                    aria-label={t("relayBase")}
                    spellCheck={false}
                    allowClear
                  />
                </Form.Item>
              )}
            </Form>
          </section>
        )}

        {hasModelSection && (
          <section className={styles.formSection}>
            <span className={styles.sectionTitle}>{tTranslation("model")}</span>
            <Form layout="vertical">
              {config?.model !== undefined &&
                (() => {
                  const presets = getProviderModels(service) as Array<{ label: string; value: string }>;
                  const ids = localModels?.status === "ready" ? localModels.ids : [];
                  const listedIds = new Set(ids);
                  const models = [
                    ...ids.map((id) => presets.find((preset) => preset.value === id) ?? { label: id, value: id }),
                    ...presets.filter((preset) => !listedIds.has(preset.value)),
                  ];
                  const knownValues = new Set(models.map((m) => m.value.toLowerCase()));
                  const modelListMessage = localModels?.status === "empty" ? t("localModelListEmpty")
                    : localModels?.status === "auth" ? t("localModelListAuth")
                    : localModels?.status === "unavailable" ? t("localModelListUnavailable") : undefined;
                  const defaultModel = (getDefaultConfig(service)?.model as string | undefined) ?? "";
                  return (
                    <Form.Item label={`LLM ${tTranslation("model")}`} extra={t("modelExtra")} style={!hasModelParamsGrid && config?.domains === undefined && config?.sendSystemPrompt === undefined ? { marginBottom: 0 } : undefined}>
                      <Flex vertical gap={4}>
                        <AutoComplete
                          ref={modelInput}
                          options={models}
                          open={modelOpen}
                          onOpenChange={(open) => {
                            setModelOpen(open);
                            if (!open) setShowAllModels(false);
                          }}
                          value={config.model as string | undefined}
                          onChange={(value) => {
                            setShowAllModels(false);
                            handleConfigChange(service, "model", value ?? "");
                          }}
                          defaultActiveFirstOption={false}
                          showSearch={{
                            filterOption: (input, option) => {
                              const i = input.trim().toLowerCase();
                              if ((showAllModels && ids.length > 0) || !i || knownValues.has(i)) return true;
                              return String(option?.value ?? "").toLowerCase().includes(i) || String(option?.label ?? "").toLowerCase().includes(i);
                            },
                          }}
                          optionRender={(oriOption) => {
                            const value = String(oriOption.value ?? "");
                            const label = String(oriOption.label ?? value);
                            const isDefault = value === defaultModel;
                            return (
                              <div className={styles.modelOption}>
                                <Flex wrap align="center" gap={6}>
                                  <span style={{ fontWeight: isDefault ? 600 : 400 }}>{label}</span>
                                  {isDefault && (
                                    <Tag
                                      style={{
                                        margin: 0,
                                        fontSize: 10,
                                        lineHeight: "16px",
                                        padding: "0 4px",
                                        color: token.colorPrimary,
                                        background: token.colorPrimaryBg,
                                        borderColor: token.colorPrimaryBorder,
                                      }}>
                                      default
                                    </Tag>
                                  )}
                                </Flex>
                                {value !== label && <div style={{ fontSize: 12, opacity: 0.55, marginTop: 2 }}>{value}</div>}
                              </div>
                            );
                          }}
                          aria-label={`LLM ${tTranslation("model")}`}
                        >
                          <Input
                            allowClear
                            placeholder={service === "llm" ? `${tCommon("example")}: llama3.2, gpt-3.5-turbo, meta-llama/Llama-3.3-70B-Instruct-Turbo` : undefined}
                            spellCheck={false}
                          />
                        </AutoComplete>
                        {modelListUrl && (
                          <Flex align="center" wrap gap={8}>
                            <Button size="small" aria-label={t("readLocalModels")} loading={localModels?.status === "loading"} onClick={loadLocalModels}>
                              {t("readLocalModels")}
                            </Button>
                            {modelListMessage && <Text type="secondary" role="status">{modelListMessage}</Text>}
                          </Flex>
                        )}
                      </Flex>
                    </Form.Item>
                  );
                })()}

              {hasModelParamsGrid && (
                <div className={styles.paramGrid2} style={{ marginBottom: config?.domains !== undefined || config?.sendSystemPrompt !== undefined ? 14 : 0 }}>
                  {showTemperature && (
                    <Form.Item label={t("temperature")} tooltip={t("temperatureExtra")} className="!mb-0">
                      <InputNumber
                        min={0}
                        max={1.99}
                        step={0.1}
                        value={config.temperature as number | undefined}
                        onChange={(value) => handleConfigChange(service, "temperature", value ?? 0)}
                        className="!w-full"
                        aria-label={t("temperature")}
                      />
                    </Form.Item>
                  )}

                  {isLLMModel && config?.maxTokens !== undefined && (
                    <Form.Item label={t("maxTokens")} tooltip={t("maxTokensExtra")} className="!mb-0">
                      <InputNumber
                        min={0}
                        max={128000}
                        className="!w-full"
                        value={config?.maxTokens as number | undefined}
                        precision={0}
                        onChange={(value) => handleConfigChange(service, "maxTokens", value ?? 0)}
                        aria-label={t("maxTokens")}
                      />
                    </Form.Item>
                  )}

                  {thinking && thinking.options.length > 1 && (
                    <ThinkingField thinking={thinking} onChange={setThinkingDirective} />
                  )}
                </div>
              )}

              {config?.domains !== undefined && (
                <Form.Item
                  label={t("qwenMtDomains")}
                  extra={`${tCommon("example")}: The sentence is from Ali Cloud IT domain. It mainly involves computer-related software development and usage methods, including many terms related to computer software and hardware. Pay attention to professional troubleshooting terminologies and sentence patterns when translating. Translate into this IT domain style.`}
                  style={{ marginBottom: config?.sendSystemPrompt !== undefined ? 14 : 0 }}>
                  <PreviewTextArea
                    value={String(config.domains ?? "")}
                    onEdit={(text) => handleConfigChange(service, "domains", text)}
                    {...textAreaSizing(String(config.domains ?? ""), 2, 6)}
                    aria-label={t("qwenMtDomains")}
                  />
                </Form.Item>
              )}

              {config?.sendSystemPrompt !== undefined && (
                <Form.Item
                  label={t("sendSystemPrompt")}
                  htmlFor={`${service}-sendSystemPrompt`}
                  extra={t("sendSystemPromptExtra")}
                  style={{ marginBottom: 0 }}>
                  <Switch
                    id={`${service}-sendSystemPrompt`}
                    checked={config?.sendSystemPrompt !== false}
                    onChange={(checked) => handleConfigChange(service, "sendSystemPrompt", checked)}
                    aria-label={t("sendSystemPrompt")}
                  />
                </Form.Item>
              )}
            </Form>
          </section>
        )}

        {hasCallParams && (
          <Collapse
            ghost
            size="small"
            className={styles.callParamsCollapse}
            activeKey={callParamsOpen ? ["callParams"] : []}
            onChange={(keys) => setCallParamsOpen(Array.isArray(keys) ? keys.includes("callParams") : keys === "callParams")}
            items={[
              {
                key: "callParams",
                label: (
                  <div className={styles.callParamsHeader}>
                    <ControlOutlined aria-hidden />
                    <Text strong>{t("callParamsGroup")}</Text>
                    {callParamsSummary && <span className={styles.callParamsSummary}>{callParamsSummary}</span>}
                  </div>
                ),
                children: (
                  <Form layout="vertical">
                    <div className={styles.paramGrid2}>
                      {config?.chunkSize !== undefined && (
                        <Form.Item label={t("chunkSize")} tooltip={t("chunkSizeExtra")} className="!mb-0">
                          <InputNumber
                            min={1}
                            className="!w-full"
                            value={config.chunkSize as number | undefined}
                            precision={0}
                            onChange={(value) => handleConfigChange(service, "chunkSize", value ?? 1)}
                            aria-label={t("chunkSize")}
                          />
                        </Form.Item>
                      )}
                      {config?.batchSize !== undefined && (
                        <Form.Item label={t("batchSize")} tooltip={t("batchSizeExtra")} className="!mb-0">
                          <InputNumber
                            min={1}
                            className="!w-full"
                            value={config?.batchSize as number | undefined}
                            precision={0}
                            onChange={(value) => handleConfigChange(service, "batchSize", value ?? 1)}
                            aria-label={t("batchSize")}
                          />
                        </Form.Item>
                      )}
                      {isLLMModel && config?.contextWindow !== undefined && (
                        <Form.Item label={t("contextWindow")} tooltip={t("contextWindowExtra")} className="!mb-0">
                          <InputNumber
                            min={1}
                            max={500}
                            className="!w-full"
                            value={config?.contextWindow as number | undefined}
                            precision={0}
                            onChange={(value) => handleConfigChange(service, "contextWindow", value ?? 1)}
                            aria-label={t("contextWindow")}
                          />
                        </Form.Item>
                      )}
                      {isLLMModel && config?.contextBatchSize !== undefined && (
                        <Form.Item label={t("contextBatchSize")} tooltip={t("contextBatchSizeExtra")} className="!mb-0">
                          <InputNumber
                            min={1}
                            max={50}
                            className="!w-full"
                            value={config?.contextBatchSize as number | undefined}
                            precision={0}
                            onChange={(value) => handleConfigChange(service, "contextBatchSize", value ?? 1)}
                            aria-label={t("contextBatchSize")}
                          />
                        </Form.Item>
                      )}
                      {config?.delayTime !== undefined && (
                        <Form.Item label={`${t("delayTime")} (ms)`} tooltip={t("delayTimeExtra")} className="!mb-0">
                          <InputNumber
                            min={1}
                            className="!w-full"
                            value={config.delayTime as number | undefined}
                            precision={0}
                            onChange={(value) => handleConfigChange(service, "delayTime", value ?? 1)}
                            aria-label={t("delayTime")}
                          />
                        </Form.Item>
                      )}
                    </div>
                  </Form>
                ),
              },
            ]}
          />
        )}
      </div>
    </>
  );
};

const TranslationSettings = () => {
  const plansHelpId = useId();
  const t = useTranslations("TranslationSettings");
  const tCommon = useTranslations("common");
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const { translationMethod, setTranslationMethod, translationConfigs } = useTranslationContext();
  const [showHiddenProviders, setShowHiddenProviders] = useShowHiddenProviders();
  const [activeTab, setActiveTab] = useState<"service" | "prompts">("service");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "configured">("all");

  const categorizedGroups = useMemo(
    () => getVisibleCategorizedOptions(showHiddenProviders, translationMethod),
    [showHiddenProviders, translationMethod],
  );

  const statusByService = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getConfigStatus>>();
    for (const group of categorizedGroups) {
      for (const option of group.options) {
        map.set(option.value, getConfigStatus(option.value, translationConfigs?.[option.value] ?? getDefaultConfig(option.value)));
      }
    }
    return map;
  }, [categorizedGroups, translationConfigs]);

  const configuredServices = useMemo(() => {
    const list: Array<{ value: string; label: string }> = [];
    for (const group of categorizedGroups) {
      for (const option of group.options) {
        const status = statusByService.get(option.value);
        if (status !== "needs-config" || option.value === translationMethod) {
          list.push(option);
        }
      }
    }
    return list;
  }, [categorizedGroups, statusByService, translationMethod]);

  const configuredCount = useMemo(() => {
    let count = 0;
    for (const status of statusByService.values()) {
      if (status !== "needs-config") count++;
    }
    return count;
  }, [statusByService]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return categorizedGroups
      .map((group) => ({
        ...group,
        options: group.options.filter((option) => {
          if (filterMode === "configured") {
            const st = statusByService.get(option.value);
            if (st === "needs-config" && option.value !== translationMethod) return false;
          }
          if (!q) return true;
          return option.label.toLowerCase().includes(q) || option.value.toLowerCase().includes(q);
        }),
      }))
      .filter((group) => group.options.length > 0);
  }, [categorizedGroups, filterMode, searchQuery, statusByService, translationMethod]);

  const codingPlansToggle = (
    <details className={styles.providerAdvanced}>
      <summary>{showHiddenProviders ? t("showCodingPlans") : tCommon("advancedSettings")}</summary>
      <Flex vertical gap={6}>
        <Flex component="label" className="cursor-pointer" align="center" gap="small">
          <Switch size="small" checked={showHiddenProviders} onChange={setShowHiddenProviders} aria-label={t("showCodingPlans")} aria-describedby={plansHelpId} />
          <span>{t("showCodingPlans")}</span>
        </Flex>
        <Text type="secondary" id={plansHelpId}>{t("showCodingPlansHelp")}</Text>
      </Flex>
    </details>
  );

  const tabSwitcher = (
    <div className={styles.detailTopTabs}>
      <Segmented
        block={isMobile}
        size="small"
        value={activeTab}
        onChange={(v) => setActiveTab(v as "service" | "prompts")}
        options={[
          { label: t("serviceConfigTab"), value: "service" },
          { label: t("globalPrompts"), value: "prompts" },
        ]}
      />
    </div>
  );

  return (
    <div className={styles.root}>
      <div className={styles.workbench}>
        {isMobile ? (
          <div className={styles.mobilePicker}>
            <Flex vertical gap={4}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t("selectService")}
              </Text>
              <Select
                style={{ width: "100%" }}
                showSearch={{ optionFilterProp: ["label", "value"] }}
                notFoundContent={t("noMatchingProviders")}
                value={translationMethod}
                onChange={(v) => {
                  setTranslationMethod(v);
                  setActiveTab("service");
                }}
                options={categorizedGroups}
                aria-label={t("selectService")}
              />
            </Flex>
            {configuredServices.length > 0 && (
              <Space wrap size={[4, 4]}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t("configuredServices")}:
                </Text>
                {configuredServices.map((s) => (
                  <CheckableTag
                    key={s.value}
                    checked={s.value === translationMethod}
                    onChange={() => {
                      setTranslationMethod(s.value);
                      setActiveTab("service");
                    }}
                    {...({
                      tabIndex: 0,
                      onKeyDown: (e: KeyboardEvent<HTMLSpanElement>) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setTranslationMethod(s.value);
                          setActiveTab("service");
                        }
                      },
                    } as Record<string, unknown>)}>
                    {s.label}
                  </CheckableTag>
                ))}
              </Space>
            )}
          </div>
        ) : (
          <aside className={styles.sidebar} aria-label={t("selectService")}>
            <div className={styles.sidebarHeader}>
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined aria-hidden />}
                placeholder={t("searchProviders")}
                aria-label={t("searchProviders")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <div className={styles.sidebarFilterRow}>
                <button
                  type="button"
                  className={`${styles.filterPill} ${filterMode === "all" ? styles.filterPillActive : ""}`}
                  aria-pressed={filterMode === "all"}
                  onClick={() => setFilterMode("all")}>
                  {t("filterAll")}
                </button>
                <button
                  type="button"
                  className={`${styles.filterPill} ${filterMode === "configured" ? styles.filterPillActive : ""}`}
                  aria-pressed={filterMode === "configured"}
                  onClick={() => setFilterMode("configured")}>
                  {`${t("configuredServices")} (${configuredCount})`}
                </button>
              </div>
            </div>

            <div className={styles.sidebarList}>
              {filteredGroups.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("noMatchingProviders")} />
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.label} className={styles.groupBlock}>
                    <div className={styles.groupTitle}>{group.label}</div>
                    {group.options.map((option) => {
                      const isActive = option.value === translationMethod;
                      const st = statusByService.get(option.value);
                      return (
                        <button
                          type="button"
                          key={option.value}
                          className={`${styles.providerItem} ${isActive ? styles.providerItemActive : ""}`}
                          aria-current={isActive ? "true" : undefined}
                          onClick={() => {
                            setTranslationMethod(option.value);
                            setActiveTab("service");
                          }}>
                          <span className={styles.providerLabel}>{option.label}</span>
                          {st === "free" ? (
                            <span className={styles.statusBadgeFree}>Free</span>
                          ) : st === "configured" ? (
                            <span aria-hidden className={styles.statusDotConfigured} style={{ background: token.colorSuccess }} />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </aside>
        )}

        <div className={styles.detailPane}>
          {activeTab === "service" ? (
            translationMethod === "tinytranslate" ? (
              (() => {
                const tinyProvider = TRANSLATION_PROVIDERS.find((p) => p.value === "tinytranslate");
                return (
                  <TinyModelManager
                    topBarLeft={tabSwitcher}
                    serviceLabel={tinyProvider?.label ?? "TinyTranslate (Beta)"}
                    docsUrl={typeof tinyProvider?.docs === "string" ? tinyProvider.docs : undefined}
                    docsLabel={`API ${t("docs")}`}
                  />
                );
              })()
            ) : <ServiceSettingsForm key={translationMethod} service={translationMethod} topBarLeft={tabSwitcher} />
          ) : (
            <>
              <div className={styles.detailTopBar}>{tabSwitcher}</div>
              <div className={styles.detailBody}>
                <GlobalPromptsPanel embedded />
              </div>
            </>
          )}
        </div>
      </div>

      <footer className={styles.globalFooter}>
        {codingPlansToggle}
        <div className={styles.globalFooterAction}>
          <ClearTranslationCache />
        </div>
      </footer>
    </div>
  );
};

export default TranslationSettings;
