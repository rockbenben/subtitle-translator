"use client";

import "./translationControls.css";
import { useCallback, useId, useMemo, useState } from "react";
import { ConfigProvider, Select, Switch, Flex, Tooltip, Typography, Checkbox, Input, Button, Tag, Divider, theme } from "antd";
import type { SelectProps } from "antd";
import { SearchOutlined, SwapOutlined, CaretRightOutlined, CaretDownOutlined, GlobalOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useLanguageOptions, filterLanguageOption } from "@/app/components/languages";
import { LANGUAGE_GROUPS, LANGUAGE_PRESETS, getSupportedTargetCodes, isMethodSupportedForLanguage, isQwenMtLite, sharesTinyPack } from "@/app/lib/translation";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { collidesWithSource } from "@/app/utils/sourceLanguageRule";

const { Text } = Typography;

type LangOption = ReturnType<typeof useLanguageOptions>["targetOptions"][number];

interface LanguageSelectorProps {
  sourceLanguage: string;
  targetLanguage: string;
  targetLanguages: string[];
  multiLanguageMode: boolean;
  handleLanguageChange: (type: "source" | "target", value: string) => void;
  handleSwapLanguages?: () => void;
  setTargetLanguages: (value: string[]) => void;
  setMultiLanguageMode: (value: boolean) => void;
  /** 可选：在多语言切换行旁展示“批量配置多语言”快捷按钮。 */
  onOpenBatchMultiLang?: () => void;
  /** 当前翻译服务：决定「全选可用」的可用集合（不同服务支持的语言不同）。 */
  translationMethod: string;
  translationModel?: string;
  /**
   * 翻译进行中整块禁用。语言在点「翻译」那一刻就被闭包快照定死,运行中改只会
   * 让控件翻转而产物纹丝不动 —— 想换语言,先取消(缓存即断点),改完再跑。
   */
  disabled?: boolean;
}

/**
 * Shared component for source/target language selection with multi-language mode toggle.
 * Used in SubtitleTranslator, MDTranslator, and JSONTranslator.
 *
 * UX for 122 languages:
 * - Single-select: antd showSearch + a "Recent" optGroup pinned on top (last 5 picks)
 * - Multi-select popup: regional groups (Common / Europe / Middle East / etc.)
 *   collapsed by default except "Common"; search auto-expands; preset buttons
 *   ("Top 10 World" / "European Mainstream" / etc.) for one-tap bulk pick;
 *   selected chips above the grid let user see + remove individual picks;
 *   mobile single-column grid so long native labels don't overflow.
 */
const LanguageSelector = ({ sourceLanguage, targetLanguage, targetLanguages, multiLanguageMode, handleLanguageChange, handleSwapLanguages, setTargetLanguages, setMultiLanguageMode, onOpenBatchMultiLang, translationMethod, translationModel, disabled = false }: LanguageSelectorProps) => {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const { sourceOptions, targetOptions } = useLanguageOptions();
  const isMobile = useIsMobile();
  const restrictToModel = translationMethod === "tinytranslate" || isQwenMtLite(translationMethod, translationModel);
  const isAvailableForModel = useCallback(
    (code: string) => !restrictToModel || isMethodSupportedForLanguage(translationMethod, code, translationModel),
    [restrictToModel, translationMethod, translationModel],
  );
  const isAvailableTarget = useCallback(
    (code: string) => isAvailableForModel(code) && !sharesTinyPack(translationMethod, sourceLanguage, code),
    [isAvailableForModel, translationMethod, sourceLanguage],
  );
  const swapDisabled = disabled || sourceLanguage === "auto" || multiLanguageMode || !isAvailableForModel(sourceLanguage) || !isAvailableTarget(targetLanguage);
  const { token } = theme.useToken();
  const sourceSelectId = useId();
  const targetSelectId = useId();
  // 最近 5 个选过的语言置顶(122 条里免得翻找);auto 不算语言。重选视为"最新":去重后前插。
  const [recentLanguages, setRecentLanguages] = useLocalStorage<string[]>("translation-recentLanguages", []);
  const pushRecentLanguage = (code: string) => {
    if (!code || code === "auto") return;
    setRecentLanguages((prev) => [code, ...prev.filter((c) => c !== code)].slice(0, 5));
  };
  const [searchValue, setSearchValue] = useState("");

  // Wrap the prop callback so single-select picks land in the recent list.
  const handleLanguagePick = (type: "source" | "target", value: string) => {
    const available = type === "source" ? isAvailableForModel : isAvailableTarget;
    if (!available(value)) return;
    pushRecentLanguage(value);
    handleLanguageChange(type, value);
  };

  // Build a code → LangOption lookup for O(1) access while grouping.
  const targetByCode = useMemo(() => new Map(targetOptions.map((o) => [o.value, o])), [targetOptions]);

  // For the single-select Selects: prepend a "Recent" optGroup when the user
  // has picked anything before. Falls back to flat list (current behavior) for
  // first-time users. Antd accepts a mixed array (options + optGroups), so the
  // wide return type is intentional.
  const buildSingleSelectOptions = useCallback(
    (allOptions: LangOption[], selected: string, available: (code: string) => boolean): SelectProps["options"] => {
      // Keep the label of a saved incompatible option on screen, but don't
      // let it be re-selected or silently overwrite the stored preference.
      const options = allOptions.flatMap((option) =>
        available(option.value) ? [option] : option.value === selected ? [{ ...option, disabled: true }] : [],
      );
      if (recentLanguages.length === 0) return options;
      const byCode = new Map(options.map((option) => [option.value, option]));
      const recentOpts = recentLanguages.map((c) => byCode.get(c)).filter((o): o is LangOption => !!o);
      if (recentOpts.length === 0) return options;
      const recentSet = new Set(recentLanguages);
      const rest = options.filter((o) => !recentSet.has(o.value));
      return [
        { label: tTranslation("recentLanguages"), options: recentOpts },
        { label: tTranslation("langGroupCommon"), options: rest },
      ];
    },
    [recentLanguages, tTranslation],
  );
  const sourceSelectOptions = useMemo(
    () => buildSingleSelectOptions(sourceOptions, sourceLanguage, isAvailableForModel),
    [sourceOptions, sourceLanguage, buildSingleSelectOptions, isAvailableForModel],
  );
  const targetSelectOptions = useMemo(
    () => buildSingleSelectOptions(targetOptions, targetLanguage, isAvailableTarget),
    [targetOptions, targetLanguage, buildSingleSelectOptions, isAvailableTarget],
  );

  // ── Multi-select popup state ─────────────────────────────────────────────
  // Track per-group expanded state. Common is expanded by default — that's
  // the entry point for most users; the rest fold to keep the popup compact.
  // When search is active we ignore this and expand every visible group.
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => ({ common: true }));

  // Filter groups + their codes based on search. Empty groups disappear so
  // the popup shrinks to just matches. Comparison uses the same predicate
  // as the single-select search (label / name / value).
  //
  // 源语言先剔掉:源语言不能同时当目标(translateCore 遇到 source === target
  // 直接原文短路,lib/translation/pipeline.ts)。网格里摆出来就是邀请用户选它。
  // 判据用共享的那一份(utils/sourceLanguageRule)—— 显示层与写入口同源。
  const visibleGroups = useMemo(() => {
    const groups = LANGUAGE_GROUPS.map((g) => ({ ...g, codes: g.codes.filter((c) => !collidesWithSource(c, sourceLanguage) && isAvailableTarget(c)) }));
    if (!searchValue.trim()) return groups.filter((g) => g.codes.length > 0);
    return groups
      .map((g) => ({
        ...g,
        codes: g.codes.filter((c) => {
          const opt = targetByCode.get(c);
          return opt ? filterLanguageOption({ input: searchValue, option: opt }) : false;
        }),
      }))
      .filter((g) => g.codes.length > 0);
  }, [searchValue, targetByCode, sourceLanguage, isAvailableTarget]);

  const isExpanded = (key: string) => (searchValue.trim() ? true : !!expandedGroups[key]);
  const toggleGroup = (key: string) => {
    if (searchValue.trim()) return; // disabled during search (everything is forced open)
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCheckboxChange = (value: string, checked: boolean) => {
    if (checked) {
      if (isAvailableTarget(value)) setTargetLanguages([...new Set([...targetLanguages, value])]);
    }
    else setTargetLanguages(targetLanguages.filter((v) => v !== value));
  };

  const applyPreset = (codes: readonly string[]) => {
    // 预设里也可能含源语言(「Top 10 World」这类清单是写死的)—— 一并剔掉。
    setTargetLanguages([...new Set([...targetLanguages, ...codes.filter((c) => !collidesWithSource(c, sourceLanguage) && isAvailableTarget(c))])]);
  };

  const handleClearAll = () => setTargetLanguages([]);

  const supportedTargetCodes = useMemo(() => getSupportedTargetCodes(translationMethod, translationModel), [translationMethod, translationModel]);
  // 源语言不能同时当目标:translateCore 遇到 source === target 直接原文短路
  // (lib/translation/pipeline.ts),选进去只会产出一份「译文 = 原文」的文件,
  // 还被当成功计进导出条数。源语言是 auto 时它本就不在目标表里。
  const selectableTargetCodes = useMemo(() => supportedTargetCodes.filter((code) => !collidesWithSource(code, sourceLanguage) && isAvailableTarget(code)), [supportedTargetCodes, sourceLanguage, isAvailableTarget]);

  const selectedSet = new Set(targetLanguages);

  const popupRender = () => (
    <div
      style={{
        padding: token.paddingXS,
        minWidth: isMobile ? "min(90vw, 360px)" : 520,
        maxWidth: isMobile ? "min(95vw, 480px)" : 800,
      }}>
      <Input
        prefix={<SearchOutlined />}
        placeholder={t("search")}
        value={searchValue}
        onChange={(e) => setSearchValue(e.target.value)}
        allowClear
        style={{ marginBottom: 8 }}
      />

      {/* Quick-pick presets — merge into selection (don't replace). */}
      <Flex gap={4} wrap style={{ marginBottom: 8 }}>
        {LANGUAGE_PRESETS.map((p) => (
          <Button key={p.key} size="small" onClick={() => applyPreset(p.codes)}>
            {tTranslation(p.labelKey)}
          </Button>
        ))}
        {/* 替换而非合并：之前用别的服务选过、当前服务不支持的语言必须一起清掉，
            否则点「翻译」会被 validate 整单拒绝（多语言模式逐个校验，命中一个就停）。 */}
        <Button size="small" onClick={() => setTargetLanguages(selectableTargetCodes)} disabled={selectableTargetCodes.length === 0 || undefined}>
          {tTranslation("selectAllSupported", { count: selectableTargetCodes.length })}
        </Button>
        <Button size="small" onClick={handleClearAll} disabled={targetLanguages.length === 0 || undefined}>
          {t("clearAll")}
        </Button>
      </Flex>

      {/* Selected chips — each removable. Caps display + count at end. */}
      {targetLanguages.length > 0 && (
        <>
          <Flex wrap gap={4} style={{ marginBottom: 8 }}>
            {targetLanguages.slice(0, 30).map((c) => {
              const opt = targetByCode.get(c);
              return (
                <Tag key={c} closable onClose={() => handleCheckboxChange(c, false)} style={{ margin: 0 }}>
                  {opt?.label ?? c}
                </Tag>
              );
            })}
            <Text type="secondary" style={{ fontSize: 12, alignSelf: "center" }}>
              {t("selectedCount", { count: targetLanguages.length })}
            </Text>
          </Flex>
          <Divider style={{ margin: "4px 0 8px" }} />
        </>
      )}

      <div style={{ maxHeight: 320, overflowY: "auto" }}>
        {visibleGroups.length === 0 && (
          <Text type="secondary" style={{ display: "block", padding: token.paddingSM, textAlign: "center" }}>
            {t("search")}: 0
          </Text>
        )}
        {visibleGroups.map((g) => {
          const expanded = isExpanded(g.key);
          const selectedInGroup = g.codes.filter((c) => selectedSet.has(c)).length;
          return (
            <div key={g.key} style={{ marginBottom: 4 }}>
              <Flex
                align="center"
                gap={4}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={tTranslation(g.labelKey)}
                onClick={() => toggleGroup(g.key)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleGroup(g.key);
                  }
                }}
                style={{
                  cursor: searchValue.trim() ? "default" : "pointer",
                  padding: "4px 4px",
                  userSelect: "none",
                  background: token.colorFillTertiary,
                  borderRadius: token.borderRadiusSM,
                }}>
                {expanded ? <CaretDownOutlined style={{ fontSize: 10 }} /> : <CaretRightOutlined style={{ fontSize: 10 }} />}
                <Text strong style={{ fontSize: 12 }}>
                  {tTranslation(g.labelKey)}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {selectedInGroup > 0 ? `${selectedInGroup}/${g.codes.length}` : g.codes.length}
                </Text>
              </Flex>
              {expanded && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)",
                    gap: 4,
                    padding: "4px 8px",
                  }}>
                  {g.codes.map((c) => {
                    const opt = targetByCode.get(c);
                    if (!opt) return null;
                    return (
                      <Checkbox key={c} checked={selectedSet.has(c)} onChange={(e) => handleCheckboxChange(c, e.target.checked)} style={{ margin: 0 }}>
                        <Text style={{ fontSize: 13 }}>{opt.label}</Text>
                      </Checkbox>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    // ConfigProvider 一点锁全:两个 Select、交换按钮、多语言开关都消费
    // DisabledContext;多选弹层锁上后根本打不开,里面的控件无需单独处理。
    <ConfigProvider componentDisabled={disabled}>
    <div
      style={{
        padding: token.paddingSM,
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
      }}>
      {/* 响应式单层 CSS Grid 由 translationControls.css .lang-selector-grid 驱动，消除 SSR / hydrate 跳动。 */}
      <div className={`lang-selector-grid${handleSwapLanguages ? "" : " lang-selector-grid-no-swap"}`}>
        <label htmlFor={sourceSelectId} className="lang-selector-source-label">
          {tTranslation("sourceLanguage")}
        </label>
        <div className="lang-selector-source-control">
          <Select
            id={sourceSelectId}
            value={sourceLanguage}
            onChange={(e) => handleLanguagePick("source", e)}
            options={sourceSelectOptions}
            placeholder={tTranslation("selectSourceLanguage")}
            showSearch={{
              optionFilterProp: "children",
              filterOption: (input, option) => filterLanguageOption({ input, option }),
            }}
            className="w-full"
            aria-label={tTranslation("sourceLanguage")}
          />
        </div>

        {handleSwapLanguages && (
          <div className="lang-selector-swap-wrap">
            <Tooltip title={`${tTranslation("sourceLanguage")} ⇄ ${tTranslation("targetLanguage")}`} placement="top">
              <Button
                type="text"
                size="small"
                className="lang-selector-swap-btn"
                icon={<SwapOutlined aria-hidden />}
                onClick={handleSwapLanguages}
                disabled={swapDisabled || undefined}
                aria-label={`${tTranslation("sourceLanguage")} ⇄ ${tTranslation("targetLanguage")}`}
              />
            </Tooltip>
          </div>
        )}

        <label htmlFor={targetSelectId} className="lang-selector-target-label">
          {tTranslation("targetLanguage")}
        </label>
        <div className="lang-selector-target-control">
          {!multiLanguageMode ? (
            <Select
              id={targetSelectId}
              value={targetLanguage}
              onChange={(e) => handleLanguagePick("target", e)}
              options={targetSelectOptions}
              placeholder={tTranslation("selectTargetLanguage")}
              showSearch={{
                optionFilterProp: "children",
                filterOption: (input, option) => filterLanguageOption({ input, option }),
              }}
              className="w-full"
              aria-label={tTranslation("targetLanguage")}
            />
          ) : (
            <Select
              id={targetSelectId}
              open={undefined}
              value={targetLanguages.length > 0 ? t("selectedCount", { count: targetLanguages.length }) : undefined}
              placeholder={tTranslation("selectMultiTargetLanguages")}
              popupRender={popupRender}
              // Lock to bottomRight: target Select sits in the right column;
              // popping leftward keeps the wide popup inside the viewport
              // regardless of where antd's auto-flip would have decided to
              // place it. Min 480/max 720 caps so long native labels can't
              // stretch the popup into the next county.
              placement="bottomRight"
              popupStyle={{
                // Fixed widths on desktop — 800px fits 3-col grid with the
                // longest native labels (海地克里奥尔语 / Kreyòl ayisyen) and
                // any modern viewport ≥ 1024 holds it. Mobile uses vw-bounded
                // since phones span 320-430px viewport.
                minWidth: isMobile ? "min(90vw, 360px)" : 520,
                maxWidth: isMobile ? "min(95vw, 480px)" : 800,
              }}
              className="w-full"
              aria-label={tTranslation("targetLanguage")}
              popupMatchSelectWidth={false}
              onOpenChange={(open) => {
                if (!open) setSearchValue("");
              }}
            />
          )}
        </div>
      </div>

      <Flex justify={onOpenBatchMultiLang ? "space-between" : "end"} align="center" gap={8} style={{ marginTop: token.marginXS }}>
        {onOpenBatchMultiLang && (
          <Tooltip title={tTranslation("batchEditMultiLangTooltip")}>
            <Button
              type="text"
              size="small"
              icon={<GlobalOutlined aria-hidden />}
              disabled={disabled}
              onClick={onOpenBatchMultiLang}
              aria-label={tTranslation("batchEditMultiLangTooltip")}
              style={{ paddingInline: 4, color: token.colorTextSecondary }}
            />
          </Tooltip>
        )}
        <Tooltip title={tTranslation("multiLanguageModeTooltip")} placement="bottom">
          {/* 整个 label 可点（点文字就能切），但它只有 22px 高 —— 差 2px
              到 WCAG 2.2 SC 2.5.8 的 24px 下限。py-1 撑高、-my-1 抵消，版式不变。 */}
          <label className="inline-flex items-center gap-1.5 cursor-pointer py-1 -my-1">
            <Switch
              size="small"
              checked={multiLanguageMode}
              onChange={(checked) => {
                // 切到多语言模式时把当前 targetLanguage 也带进 targetLanguages,
                // 避免「target=en + 开多语言 → 实际只翻 zh」的反直觉行为。模式包装器
                // 只清旧预览/进度、不读取 targetLanguages，因此不会覆盖同一 tick 里
                // MultiLanguageSettingsModal 刚写入的选择。
                if (checked && isAvailableTarget(targetLanguage) && !targetLanguages.includes(targetLanguage)) {
                  setTargetLanguages([...targetLanguages, targetLanguage]);
                }
                setMultiLanguageMode(checked);
              }}
              aria-label={tTranslation("multiLanguageMode")}
            />
            <Text type="secondary">{tTranslation("multiLanguageMode")}</Text>
          </label>
        </Tooltip>
      </Flex>

      {multiLanguageMode && targetLanguages.length > 0 && (
        <Flex wrap gap={4} style={{ marginTop: token.marginXS }}>
          {targetLanguages.slice(0, 6).map((c) => {
            const opt = targetByCode.get(c);
            return (
              <Tag
                key={c}
                closable={!disabled}
                onClose={disabled ? undefined : () => handleCheckboxChange(c, false)}
                style={{ margin: 0 }}>
                {opt?.label ?? c}
              </Tag>
            );
          })}
          {targetLanguages.length > 6 && (
            <Tag style={{ margin: 0 }}>+{targetLanguages.length - 6}</Tag>
          )}
        </Flex>
      )}
    </div>
    </ConfigProvider>
  );
};

export default LanguageSelector;
