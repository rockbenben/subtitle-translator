"use client";

import React, { useState, useMemo } from "react";
import { Drawer, Segmented, AutoComplete, Button, InputNumber, Form, Row, Col, Typography, App, Switch, theme } from "antd";
import { useTranslations } from "next-intl";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { ASS_STYLE_PRESETS, ASS_STYLE_PRESET_KEYS, assCharsPerLine, type AssStyleConfig, type AssLineStyle, type AssStylePreset } from "@/app/lib/translation/formats/subtitle";
import { FONT_SUGGESTION_GROUPS } from "./assFonts";
import AssStylePreview, { hexToRgba, textEffectShadow } from "./AssStylePreview";
import previewStyles from "./assStylePreview.module.css";
import Section from "@/app/components/styled/Section";

const { Text } = Typography;
const PRESET_ITEMS: readonly (AssStylePreset | "custom")[] = [...ASS_STYLE_PRESET_KEYS, "custom"];

function parseHexColor(value: string): { rgbHex: string; alphaPct: number } {
  const rgbHex = /^#[0-9a-fA-F]{6,8}$/.test(value) ? value.slice(0, 7).toLowerCase() : "#000000";
  const alphaPct = /^#[0-9a-fA-F]{8}$/.test(value)
    ? Math.round((parseInt(value.slice(7, 9), 16) / 255) * 100)
    : 100;
  return { rgbHex, alphaPct };
}

function formatHexColor(rgbHex: string, alphaPct: number, allowAlpha: boolean): string {
  const base = rgbHex.slice(0, 7).toUpperCase();
  if (!allowAlpha || alphaPct >= 100) return base;
  const alphaByte = Math.max(0, Math.min(255, Math.round((alphaPct / 100) * 255)))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  return `${base}${alphaByte}`;
}

function AssColorField({
  value,
  allowAlpha,
  label,
  borderColor,
  backgroundColor,
  borderRadius,
  onChange,
}: {
  value: string;
  allowAlpha: boolean;
  label: string;
  borderColor: string;
  backgroundColor: string;
  borderRadius: number;
  onChange: (nextHex: string) => void;
}) {
  const { rgbHex, alphaPct } = parseHexColor(value);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <input
        type="color"
        aria-label={label}
        value={rgbHex}
        onChange={(e) => onChange(formatHexColor(e.target.value, alphaPct, allowAlpha))}
        style={{
          width: 32,
          height: 32,
          padding: 2,
          border: `1px solid ${borderColor}`,
          borderRadius,
          background: backgroundColor,
          cursor: "pointer",
          flexShrink: 0,
        }}
      />
      {allowAlpha && (
        <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0, flex: 1 }}>
          <input
            type="range"
            min={0}
            max={100}
            value={alphaPct}
            aria-label={`${label} %`}
            onChange={(e) => onChange(formatHexColor(rgbHex, Number(e.target.value), true))}
            style={{ width: "100%", minWidth: 40, accentColor: "var(--accent)", cursor: "pointer" }}
          />
          <span className="font-mono text-xs tabular-nums" style={{ color: "var(--text-secondary)", flexShrink: 0 }}>
            {alphaPct}%
          </span>
        </div>
      )}
    </div>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  config: AssStyleConfig;
  preset: AssStylePreset | "custom";
  /** 上次自定义的配置(单独保存)—— 切到预设再切回「自定义」时恢复,不丢编辑。 */
  customStyle: AssStyleConfig;
  /** 单一回调:同时更新 config 与 preset(避免两个 setState 的时序问题)。 */
  onChange: (config: AssStyleConfig, preset: AssStylePreset | "custom") => void;
  isOriginalFirst: boolean;
  sourceLang: string;
  targetLang: string;
  sourceSample?: string | readonly string[];
  /** ASS 宽度自适应换行(#69)。刻意不进 AssStyleConfig:它是导出行为不是样式,预设切换不该带走。 */
  autoWrap: boolean;
  onAutoWrapChange: (v: boolean) => void;
}

const AssStyleDrawer = ({ open, onClose, config, preset, customStyle, onChange, isOriginalFirst, sourceLang, targetLang, sourceSample, autoWrap, onAutoWrapChange }: Props) => {
  const t = useTranslations("SubtitleTranslator");
  const isMobile = useIsMobile();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [systemFonts, setSystemFonts] = useState<string[]>([]);

  // 选段(含「自定义」)→ 切换配置;改字段 → 标记 custom(父层据此把配置存进 customStyle)。
  const selectPreset = (key: AssStylePreset | "custom") => {
    onChange(key === "custom" ? customStyle : ASS_STYLE_PRESETS[key], key);
  };
  const patchConfig = (patch: Partial<AssStyleConfig>) => {
    onChange({ ...config, ...patch }, "custom");
  };
  const patchLine = (which: "translation" | "original", patch: Partial<AssLineStyle>) => {
    onChange({ ...config, [which]: { ...config[which], ...patch } }, "custom");
  };

  const fontOptions = useMemo(
    () => [
      ...FONT_SUGGESTION_GROUPS.map((g) => ({
        label: t(`fontGroup.${g.labelKey}`),
        options: g.fonts.map((f) => ({ value: f, label: f })),
      })),
      ...(systemFonts.length ? [{ label: t("assSystemFontsGroup"), options: systemFonts.map((f) => ({ value: f, label: f })) }] : []),
    ],
    [systemFonts, t]
  );

  const readSystemFonts = async () => {
    const q = (window as unknown as { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts;
    if (!q) {
      message.info(t("assReadSystemFontsUnsupported"));
      return;
    }
    try {
      const fonts = await q();
      setSystemFonts(Array.from(new Set(fonts.map((f) => f.family))).sort());
    } catch {
      message.info(t("assReadSystemFontsUnsupported"));
    }
  };

  // ColorPicker 用 hex;config 存 hex。value 直接传 hex 字符串。
  const lineFields = (which: "translation" | "original", label: string) => {
    const s = config[which];
    return (
      <Section>
        <Text strong style={{ display: "block", marginBottom: 10 }}>
          {label}
        </Text>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label={t("assFontSize")} style={{ marginBottom: 8 }}>
              <InputNumber min={10} max={200} value={s.fontSize} onChange={(v) => patchLine(which, { fontSize: v ?? s.fontSize })} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item label={t("assTextColor")} style={{ marginBottom: 8 }}>
              <AssColorField
                value={s.textColor}
                allowAlpha={false}
                label={t("assTextColor")}
                borderColor={token.colorBorder}
                backgroundColor={token.colorBgContainer}
                borderRadius={token.borderRadiusSM}
                onChange={(hex) => patchLine(which, { textColor: hex })}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            {/* boxed 时 OutlineColour 即底框填充色,标签切到「底框颜色」并放开 alpha(可调透明度)。 */}
            <Form.Item label={s.boxed ? t("assBoxColor") : t("assOutlineColor")} style={{ marginBottom: 8 }}>
              <AssColorField
                value={s.outlineColor}
                allowAlpha={Boolean(s.boxed)}
                label={s.boxed ? t("assBoxColor") : t("assOutlineColor")}
                borderColor={token.colorBorder}
                backgroundColor={token.colorBgContainer}
                borderRadius={token.borderRadiusSM}
                onChange={(hex) => patchLine(which, { outlineColor: hex })}
              />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label={t("assOutline")} style={{ marginBottom: 0 }}>
              <InputNumber min={0} max={10} value={s.outline} onChange={(v) => patchLine(which, { outline: v ?? s.outline })} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label={t("assShadow")} style={{ marginBottom: 0 }}>
              <InputNumber min={0} max={10} value={s.shadow} onChange={(v) => patchLine(which, { shadow: v ?? s.shadow })} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
        </Row>
      </Section>
    );
  };

  const controlsContent = (
    <>
      <Text strong style={{ display: "block", margin: "0 0 8px" }}>
        {t("assPresetLabel")}
      </Text>
      <div
        role="radiogroup"
        aria-label={t("assPresetLabel")}
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))",
          gap: 8,
        }}>
        {PRESET_ITEMS.map((key) => {
          const selected = preset === key;
          const cfg = key === "custom" ? customStyle : ASS_STYLE_PRESETS[key];
          const [topSample, bottomSample] = isOriginalFirst
            ? [
                { style: cfg.original, text: "abc" },
                { style: cfg.translation, text: "Aa" },
              ]
            : [
                { style: cfg.translation, text: "Aa" },
                { style: cfg.original, text: "abc" },
              ];
          const label = t(`assPreset${key.charAt(0).toUpperCase()}${key.slice(1)}`);
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => selectPreset(key)}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 6,
                padding: 6,
                borderRadius: token.borderRadius,
                border: `1.5px solid ${selected ? token.colorPrimary : token.colorBorderSecondary}`,
                background: selected ? token.colorPrimaryBg : token.colorBgContainer,
                color: selected ? token.colorPrimaryText : token.colorText,
                cursor: "pointer",
                transition: "border-color 0.15s ease, background-color 0.15s ease",
              }}>
              <div className={previewStyles.swatch} aria-hidden>
                {[topSample, bottomSample].map((sample, idx) => {
                  const s = sample.style;
                  return (
                    <span
                      key={idx}
                      style={{
                        color: s.textColor,
                        fontSize: Math.max(8, Math.round(s.fontSize / 5.2)),
                        lineHeight: 1.1,
                        fontWeight: 600,
                        ...(s.boxed
                          ? { backgroundColor: hexToRgba(s.outlineColor), padding: "0 4px", borderRadius: 2 }
                          : { textShadow: textEffectShadow(s.outlineColor, Math.min(s.outline, 2), Math.min(s.shadow, 2)) }),
                      }}>
                      {sample.text}
                    </span>
                  );
                })}
              </div>
              <span style={{ fontSize: 12, fontWeight: selected ? 600 : 400, lineHeight: 1.25 }}>{label}</span>
            </button>
          );
        })}
      </div>

      <Form layout="vertical" style={{ marginTop: 14 }}>
        <Section>
          <Text strong style={{ display: "block", marginBottom: 10 }}>
            {t("assGlobalGroup")}
          </Text>
          <Form.Item label={t("assFontName")} style={{ marginBottom: 8 }}>
            <Row gutter={8}>
              <Col flex="auto">
                <AutoComplete
                  value={config.fontName}
                  onChange={(v) => patchConfig({ fontName: v })}
                  options={fontOptions}
                  placeholder={t("assFontPlaceholder")}
                  allowClear
                  showSearch={{
                    filterOption: (input, option) => {
                      const value = option && "value" in option ? String(option.value) : "";
                      return value.toLowerCase().includes(input.toLowerCase());
                    },
                  }}
                  style={{ width: "100%" }}
                />
              </Col>
              <Col flex="none">
                <Button onClick={readSystemFonts}>{t("assReadSystemFonts")}</Button>
              </Col>
            </Row>
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item label={t("assAlignment")} style={{ marginBottom: 8 }}>
                <Segmented
                  block
                  value={config.alignment}
                  onChange={(v) => patchConfig({ alignment: v as number })}
                  options={[{ label: t("assAlignBottom"), value: 2 }, { label: t("assAlignTop"), value: 8 }]}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={t("assMarginV")} style={{ marginBottom: 8 }}>
                <InputNumber min={0} max={500} value={config.marginV} onChange={(v) => patchConfig({ marginV: v ?? config.marginV })} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item label={t("assAutoWrap")} tooltip={t("assAutoWrapTooltip")} htmlFor="ass-auto-wrap" style={{ marginBottom: 0 }}>
            <Row align="middle" justify="space-between">
              <Switch id="ass-auto-wrap" checked={autoWrap} onChange={onAutoWrapChange} aria-label={t("assAutoWrap")} />
              <Text type="secondary">{t("assAutoWrapCapacity", { trans: assCharsPerLine(config.translation.fontSize), orig: assCharsPerLine(config.original.fontSize) })}</Text>
            </Row>
          </Form.Item>
        </Section>
        {lineFields("translation", t("assTranslationStyle"))}
        {lineFields("original", t("assOriginalStyle"))}
      </Form>
    </>
  );

  return (
    <Drawer
      title={t("assStyleTitle")}
      open={open}
      onClose={onClose}
      size={isMobile ? "100vw" : "min(720px, 92vw)"}
      destroyOnHidden={false}
      styles={
        isMobile
          ? { body: { padding: `${token.paddingSM}px ${token.paddingMD}px ${token.paddingLG}px` } }
          : { body: { padding: 0, display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0 } }
      }>
      {isMobile ? (
        <>
          <div style={{ marginBottom: token.marginMD }}>
            <AssStylePreview config={config} isOriginalFirst={isOriginalFirst} sourceLang={sourceLang} targetLang={targetLang} sourceSample={sourceSample} />
          </div>
          {controlsContent}
        </>
      ) : (
        <>
          <div
            style={{
              flexShrink: 0,
              padding: `${token.paddingSM}px ${token.paddingLG}px`,
              background: token.colorBgElevated,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}>
            <AssStylePreview config={config} isOriginalFirst={isOriginalFirst} sourceLang={sourceLang} targetLang={targetLang} sourceSample={sourceSample} />
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: `${token.paddingMD}px ${token.paddingLG}px ${token.paddingLG}px` }}>
            {controlsContent}
          </div>
        </>
      )}
    </Drawer>
  );
};

export default AssStyleDrawer;
