"use client";

import { useState, useRef, useEffect } from "react";
import { Select, Input, Button, Tag, Space, Flex, Typography, Tooltip, App, theme } from "antd";
import { ApiOutlined, BookOutlined, DatabaseOutlined, SettingOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { getVisibleCategorizedOptions, findMethodLabel, getConfigStatus, isApiKeyOptional, LLM_MODELS, supportsGlossary, testTranslationWithTimeout, DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT } from "@/app/lib/translation";
import { describeError } from "@/app/utils";
import { pingSignature } from "@/app/hooks/translation/validation";
import { useShowHiddenProviders } from "@/app/hooks/translation/useShowHiddenProviders";
import { useTranslationContext } from "@/app/components/TranslationContext";
import { useIsMobile } from "@/app/hooks/useIsMobile";

// Visual states the tag/section can show. The first three come from
// getConfigStatus (registry single-source-of-truth); the last three are
// session-only outcomes from "Test connection".
type StatusState = "free" | "needs-config" | "configured" | "testing" | "connected" | "failed";

interface ApiStatusBlockProps {
  disabled?: boolean;
}

const ApiStatusBlock = ({ disabled = false }: ApiStatusBlockProps) => {
  const t = useTranslations("common");
  const tGlossary = useTranslations("TranslationGlossary");
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const { translationMethod, setTranslationMethod, getSelectedConfig, handleConfigChange, systemPrompt, userPrompt, setApiSettingsOpen, setGlossaryOpen, glossaryEnabled, activeGlossaryPreset, requestTimeoutSec, useCache, setUseCache } = useTranslationContext();

  const config = getSelectedConfig();
  const methodLabel = findMethodLabel(translationMethod);
  const apiKey = t("apiKey");
  const apiKeyLabel = `${methodLabel} ${apiKey}`;
  // hidden provider(订阅套餐端点)默认不在选择器里;开关本体在设置抽屉的
  // TranslationSettings,这里只共享同一个持久化值。当前选中值无条件保留。
  const [showHiddenProviders] = useShowHiddenProviders();
  const visibleOptions = getVisibleCategorizedOptions(showHiddenProviders, translationMethod);

  const [sessionStatus, setSessionStatus] = useState<"idle" | "testing" | "connected" | "failed">("idle");
  const [testId, setTestId] = useState(0);

  // Mirror testId into a ref so the async handleTest below can read the
  // latest value after `await` (closure captures snapshot, ref reads live).
  const testIdRef = useRef(testId);
  useEffect(() => {
    testIdRef.current = testId;
  }, [testId]);

  // Invalidate any stale session test result whenever the tested identity
  // changes — handles edits made from this block AND from the API Settings
  // tab (model/url/apiKey both map to translationConfigs[method]).
  // Render-time pattern (React docs § "Adjusting state when a prop changes"):
  // detect against the previous render's snapshot and reset synchronously.
  // React discards the in-progress render and immediately re-renders with
  // the cleared state — no useEffect cascading render needed.
  // 失效判据 = pingSignature(「决定 wire 打到哪」的那组字段,逐字段的理由写在
  // validation.ts 里那个对象字面量的字段注释上)。此前这里手抄了一份同样的
  // 清单,靠注释与它同步 —— 加 relayBase 时就得两处都改,而只有 pingSignature
  // 有回归测试。
  const identity = pingSignature(translationMethod, config);
  const [prevIdentity, setPrevIdentity] = useState(identity);
  if (prevIdentity !== identity) {
    setPrevIdentity(identity);
    setSessionStatus("idle");
    setTestId((t) => t + 1);
  }

  const baseStatus = getConfigStatus(translationMethod, config);

  const status: StatusState = sessionStatus === "testing"
    ? "testing"
    : sessionStatus === "connected"
      ? "connected"
      : sessionStatus === "failed"
        ? "failed"
        : baseStatus;

  const handleTest = async () => {
    const id = testId + 1;
    setTestId(id);
    setSessionStatus("testing");
    const effectiveSystem = systemPrompt?.trim() ? systemPrompt : DEFAULT_SYSTEM_PROMPT;
    const effectiveUser = userPrompt?.trim() ? userPrompt : DEFAULT_USER_PROMPT;
    // 共用入口统一处理超时(= requestTimeoutSec,与正式翻译同源)与
    // thinking 参数派生 —— 原则与实现都在 testTranslationWithTimeout。
    const { error, timedOut } = await testTranslationWithTimeout(translationMethod, config, requestTimeoutSec, effectiveSystem, effectiveUser);
    if (id !== testIdRef.current) return;
    if (!error) {
      setSessionStatus("connected");
      message.success(t("apiStatusConnected"));
    } else {
      // testTranslation returns the caught error object — describeError keeps the
      // raw reason (401/403/CORS/…) and appends the status-mapped i18n hint.
      // 超时触发的 abort:报"超时"分类,而不是裸的 DOMException abort 文案。
      setSessionStatus("failed");
      message.error(`${t("apiStatusFailed")}: ${timedOut ? t("apiStatusTimeout") : describeError(error, t)}`, 10);
    }
  };

  const handleMethodChange = (v: string) => {
    setTranslationMethod(v);
    // render-time identity check above resets sessionStatus on the ensuing render.
  };

  const handleApiKeyChange = (v: string) => {
    handleConfigChange(translationMethod, "apiKey", v);
    // render-time identity check above resets sessionStatus on the ensuing render.
  };

  const tagColor: Record<StatusState, string> = {
    free: "default",
    "needs-config": "processing",
    configured: "default",
    testing: "processing",
    connected: "success",
    failed: "error",
  };

  const tagText: Record<StatusState, string> = {
    free: t("apiStatusFreeApi"),
    "needs-config": t("apiStatusNeedsConfig"),
    configured: t("apiStatusConfigured"),
    testing: t("apiStatusTesting"),
    connected: t("apiStatusConnected"),
    failed: t("apiStatusFailed"),
  };

  // Craft Studio restrained surface: keep the container fill and perimeter
  // neutral (colorFillQuaternary + colorBorderSecondary) instead of washing the
  // entire card yellow/green/red, and signal active state with a 3px logical
  // start accent bar paired with the semantic Tag:
  //   - needs-config: cobalt guidance bar (missing credentials is a setup prompt, not a warning)
  //   - connected: green bar (confirmed working this session)
  //   - failed: red bar (last test failed)
  // "free" and "configured" remain unaccented — connectivity is unverified.
  const startAccentColor =
    status === "connected" ? token.colorSuccess :
    status === "needs-config" ? token.colorPrimary :
    status === "failed" ? token.colorError :
    undefined;

  // apiKey 输入框只对【真的需要 key】的服务显示,判据与保存校验、服务层同一个。
  const showApiKey = config?.apiKey !== undefined && !isApiKeyOptional(translationMethod);
  const activeModel = LLM_MODELS.includes(translationMethod) && typeof config?.model === "string" ? config.model.trim() : "";

  return (
    <section
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        ...(startAccentColor ? { borderInlineStart: `3px solid ${startAccentColor}` } : {}),
        borderRadius: token.borderRadius,
        padding: token.paddingSM,
        marginBottom: token.marginSM,
      }}>
      <Flex justify="space-between" align="center" wrap gap={6} style={{ marginBottom: token.marginXS }}>
        <Space size="small">
          <ApiOutlined />
          <Typography.Text strong>{t("translationAPI")}</Typography.Text>
          <Tag color={tagColor[status]} style={{ margin: 0 }}>{tagText[status]}</Tag>
        </Space>
        {activeModel && (
          <Tooltip title={activeModel}>
            <Tag
              className="font-mono"
              role="button"
              tabIndex={disabled ? -1 : 0}
              aria-disabled={disabled}
              onClick={disabled ? undefined : () => setApiSettingsOpen(true)}
              onKeyDown={(e) => {
                if (disabled) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setApiSettingsOpen(true);
                }
              }}
              style={{
                margin: 0,
                maxWidth: 180,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled ? 0.5 : 1,
                fontSize: 11.5,
              }}>
              {activeModel}
            </Tag>
          </Tooltip>
        )}
      </Flex>

      {/* Mobile: stack Select on top, apiKey input below — 145px-each compact
          row truncates "Custom (OpenAI-compatible)" / "TokenHub (Tencent)"
          beyond recognition. Desktop keeps the dense single-row layout. */}
      {isMobile ? (
        <Flex vertical gap={token.marginXS}>
          <Select
            showSearch
            value={translationMethod}
            onChange={handleMethodChange}
            options={visibleOptions}
            style={{ width: "100%" }}
            disabled={disabled}
            aria-label={t("translationAPI")}
          />
          {showApiKey && (
            <Input.Password
              autoComplete="off"
              placeholder={apiKeyLabel}
              value={config.apiKey as string | undefined}
              onChange={(e) => handleApiKeyChange(e.target.value)}
              style={{ width: "100%" }}
              disabled={disabled}
              aria-label={apiKeyLabel}
            />
          )}
        </Flex>
      ) : (
        <Space.Compact className="w-full">
          <Select
            showSearch
            value={translationMethod}
            onChange={handleMethodChange}
            options={visibleOptions}
            style={{ flex: 1, minWidth: 0 }}
            disabled={disabled}
            aria-label={t("translationAPI")}
          />
          {showApiKey && (
            <Tooltip title={`${t("enter")} ${apiKeyLabel}`}>
              <Input.Password
                autoComplete="off"
                placeholder={apiKey}
                value={config.apiKey as string | undefined}
                onChange={(e) => handleApiKeyChange(e.target.value)}
                style={{ flex: 1, minWidth: 0 }}
                disabled={disabled}
                aria-label={apiKeyLabel}
              />
            </Tooltip>
          )}
        </Space.Compact>
      )}

      <Flex justify="space-between" align="center" wrap gap={4} style={{ marginTop: token.marginXS }}>
        <Space size="small" wrap>
          <Button
            size="small"
            icon={<ThunderboltOutlined aria-hidden />}
            onClick={handleTest}
            loading={sessionStatus === "testing"}
            disabled={disabled || status === "needs-config" || status === "testing"}>
            {t("testConnection")}
          </Button>
          {/* 术语表主页面入口 —— 直接打开独立的术语表管理抽屉(setGlossaryOpen),
              与「翻译服务设置」分离。启用时显示词条数(绿),未启用显示灰色入口。
              仅在当前服务有模型内术语通道时展示(supportsGlossary denylist 之外)。 */}
          {supportsGlossary(translationMethod) && (
            <Tooltip title={tGlossary("subtitle")}>
              <Tag
                color={glossaryEnabled && activeGlossaryPreset ? "success" : "default"}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled}
                aria-label={tGlossary("title")}
                style={{ cursor: disabled ? "not-allowed" : "pointer", margin: 0, opacity: disabled ? 0.5 : 1 }}
                onClick={disabled ? undefined : () => setGlossaryOpen(true)}
                onKeyDown={(e) => {
                  if (disabled) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setGlossaryOpen(true);
                  }
                }}>
                <BookOutlined style={{ marginInlineEnd: 4 }} />
                {glossaryEnabled && activeGlossaryPreset
                  ? `${tGlossary("title")} · ${(activeGlossaryPreset.terms ?? []).filter((term) => term.source.trim() && term.target.trim()).length}`
                  : tGlossary("title")}
              </Tag>
            </Tooltip>
          )}
          {/* 「缓存已关」—— 只在关闭时出现,点一下就开回来。
              关闭缓存现在会跨会话记住(translation-useCache 落盘),代价也跟着跨会话:
              之后每一轮都重复计费,中断还无法从断点继续(进度条的 resumable 同源于它)。
              ⚠ 别把这个标签当成"开关藏得太深"的补丁 —— 折叠面板的展开状态本身也落盘
              (*-collapseKeys),用户下次多半还能看见那个开关。区别在于:开关显示的是
              【状态】(一排控件里一个灰色的关态 Switch),这个琥珀标签显示的是【代价】,
              且只在异常态出现、就在状态区顶部、点一下即还原。
              ⚠ 解药是【可见 + 一键还原】,不是"下次自动开回来":自动改状态与
              「运行跑在点击那一刻的快照」这条承诺打架,而且与用户自己关掉不可区分。 */}
          {!useCache && (
            <Tooltip title={t("cacheOffTooltip")}>
              <Tag
                color="warning"
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled}
                aria-label={t("cacheOff")}
                style={{ cursor: disabled ? "not-allowed" : "pointer", margin: 0, opacity: disabled ? 0.5 : 1 }}
                onClick={disabled ? undefined : () => setUseCache(true)}
                onKeyDown={(e) => {
                  if (disabled) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setUseCache(true);
                  }
                }}>
                <DatabaseOutlined style={{ marginInlineEnd: 4 }} />
                {t("cacheOff")}
              </Tag>
            </Tooltip>
          )}
        </Space>
        {/* 运行中锁住抽屉入口 —— 抽屉内部因此完全不用锁:mask 保证「抽屉开着时
            开不了跑」(翻译按钮在遮罩后面),入口锁保证「跑着时开不了抽屉」。
            想改设置,先取消(缓存即断点),取消后这里自然解锁。 */}
        <Button
          type="link"
          size="small"
          icon={<SettingOutlined aria-hidden />}
          disabled={disabled}
          onClick={() => setApiSettingsOpen(true)}
          style={{ padding: 0, fontWeight: 500 }}>
          {t("translationServiceSettings")}
        </Button>
      </Flex>
    </section>
  );
};

export default ApiStatusBlock;
