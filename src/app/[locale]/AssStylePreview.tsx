"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { resolveAssPreview, type AssStyleConfig, type AssLineStyle } from "@/app/lib/translation/formats/subtitle";
import styles from "./assStylePreview.module.css";


// 预览画布按此高度等比缩放 ASS 字号(ASS 基于 PlayResY=1080)。
const PREVIEW_HEIGHT = 180;
const SCALE = PREVIEW_HEIGHT / 1080;

// 用 4 向 text-shadow 近似 ASS 描边(跨浏览器,比 -webkit-text-stroke 稳)。
// hex #RRGGBB 或 #RRGGBBAA → rgba()，用于 boxed 底框背景(透明度取自 hex 的 alpha 位,
// 无 alpha 位则视为不透明)。与 ASS 的 boxFill 同源,保证预览=输出。
export const hexToRgba = (hex: string): string => {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 0;
  const b = parseInt(h.slice(4, 6), 16) || 0;
  const a = h.length >= 8 ? (parseInt(h.slice(6, 8), 16) || 0) / 255 : 1;
  return `rgba(${r},${g},${b},${a})`;
};

export const textEffectShadow = (color: string, outline: number, shadow: number): string => {
  const shadows: string[] = [];
  if (outline > 0) {
    const w = Math.max(1, Math.round(outline));
    for (let dx = -w; dx <= w; dx++) {
      for (let dy = -w; dy <= w; dy++) {
        if (dx === 0 && dy === 0) continue;
        shadows.push(`${dx}px ${dy}px 0 ${color}`);
      }
    }
  }
  if (shadow > 0) {
    const offset = Math.max(1, Math.round(shadow * 1.5));
    const blur = Math.max(2, Math.round(shadow * 2));
    shadows.push(`${offset}px ${offset}px ${blur}px var(--ass-shadow-color)`);
  }
  return shadows.length > 0 ? shadows.join(", ") : "none";
};

const lineStyle = (s: AssLineStyle, font: string): React.CSSProperties => ({
  fontFamily: font,
  fontSize: Math.round(s.fontSize * SCALE * 4), // ×4:预览画布远小于 1080,放大到可读
  color: s.textColor,
  lineHeight: 1.25,
  whiteSpace: "nowrap",
  // boxed:半透明黑底框(对应 ASS BorderStyle=3 的 &H80000000),不再画描边;
  // 其余款用 text-shadow 近似描边 + 右下投影。
  ...(s.boxed ? { backgroundColor: hexToRgba(s.outlineColor), padding: "0 0.3em", textShadow: "none" } : { textShadow: textEffectShadow(s.outlineColor, s.outline, s.shadow) }),
});

const AssStylePreview = ({
  config,
  isOriginalFirst,
  sourceLang,
  targetLang,
  sourceSample,
}: {
  config: AssStyleConfig;
  isOriginalFirst: boolean;
  sourceLang: string;
  targetLang: string;
  sourceSample?: string | readonly string[];
}) => {
  const t = useTranslations("SubtitleTranslator");
  const { fonts, translation, original } = React.useMemo(
    () => resolveAssPreview(sourceLang, targetLang, config.fontName, sourceSample),
    [sourceLang, targetLang, config.fontName, sourceSample],
  );
  // 样式按角色固定:译文恒用 config.translation,原文恒用 config.original。
  const translationLine = { style: config.translation, font: fonts.translation, label: t("previewTranslation"), text: translation };
  const originalLine = { style: config.original, font: fonts.original, label: t("previewOriginal"), text: original };
  // isOriginalFirst 只决定谁在上面那行。
  const [top, bottom] = isOriginalFirst ? [originalLine, translationLine] : [translationLine, originalLine];

  const topAligned = config.alignment === 8;
  const margin = Math.min(Math.round(config.marginV * SCALE * 4), Math.round(PREVIEW_HEIGHT * 0.4));

  return (
    <div
      className={styles.canvas}
      style={{
        height: PREVIEW_HEIGHT,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: topAligned ? "flex-start" : "flex-end",
        // marginV 极端值时封顶,避免把字幕挤出预览画布(预览近似,非精确定位)。
        paddingTop: topAligned ? margin : 0,
        paddingBottom: topAligned ? 0 : margin,
        gap: 4,
        overflow: "hidden",
      }}>
      <div style={lineStyle(top.style, top.font)} title={top.label}>{top.text}</div>
      <div style={lineStyle(bottom.style, bottom.font)} title={bottom.label}>{bottom.text}</div>
    </div>
  );
};

export default AssStylePreview;
