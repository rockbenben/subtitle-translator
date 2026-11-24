"use client";

import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";
import { ConfigProvider, App, theme, Layout } from "antd";
import { ReactNode, useEffect } from "react";
import { useMounted } from "@/app/hooks/useMounted";
import { useLocale } from "next-intl";
import { getLangDir } from "rtl-detect";

export default function ThemesProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem>
      <AntdConfigProvider>{children}</AntdConfigProvider>
    </NextThemesProvider>
  );
}

/* ─────────────────────────────────────────────────────────────
   Craft Studio (Scheme A) — Daylight Studio & Obsidian Studio.
   本文件是 AntD token 色板的单一来源。globals.css 中的 --bg-* / --text-* /
   --accent-* 用于首屏 pre-paint 及服务端组件；--accent 由 AccentSync 从
   antd 实际渲染出的 colorPrimary 写回，避免 seed 与暗色算法派生值分叉。
   ───────────────────────────────────────────────────────────── */
const BLUE_LIGHT = "#2563EB";
const BLUE_DARK_SEED = "#6B9EFF"; // darkAlgorithm renders #5E89DC (5.01:1 on #161B22)
const TEXT_LIGHT = "#111827";
const TEXT_DARK = "#F0F3F8";

const stateLight = { colorSuccess: "#15803D", colorWarning: "#B45309", colorError: "#DC2626" };
const stateDark = { colorSuccess: "#4ADE80", colorWarning: "#FBBF24", colorError: "#FF7B72" };

const textTiersLight = {
  colorTextSecondary: "#4B5563",
  colorTextTertiary: "#5C6470",
  colorTextDescription: "#5C6470",
  colorTextPlaceholder: "#636B78",
};
const textTiersDark = {
  colorTextSecondary: "#9CA6B8",
  colorTextTertiary: "#8590A3",
  colorTextDescription: "#8590A3",
  colorTextPlaceholder: "#8590A3",
};

const sharedTokens = {
  fontFamily: 'var(--font-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  fontFamilyCode: 'var(--font-mono), ui-monospace, "SF Mono", Menlo, Consolas, monospace',

  borderRadiusXS: 4,
  borderRadiusSM: 6,
  borderRadius: 8,
  borderRadiusLG: 12,

  motionDurationMid: "0.18s",
  motionEaseInOut: "cubic-bezier(0.4, 0, 0.2, 1)",

  fontSize: 14,
  controlHeight: 36,
  boxShadow: "none" as const,
  boxShadowTertiary: "none" as const,
  boxShadowCard: "none" as const,
  wireframe: false,
};

const lightTokens = {
  ...sharedTokens,
  ...stateLight,
  ...textTiersLight,
  colorPrimary: BLUE_LIGHT,
  colorInfo: BLUE_LIGHT,
  colorLink: BLUE_LIGHT,
  colorBgBase: "#F6F7F9",
  colorBgContainer: "#FFFFFF",
  colorBgElevated: "#FFFFFF",
  colorBgLayout: "transparent",
  colorFillQuaternary: "#EFF1F5",
  colorFillTertiary: "#E8EBF0",
  colorTextBase: TEXT_LIGHT,
  colorBorder: "rgba(17, 24, 39, 0.16)",
  colorBorderSecondary: "rgba(17, 24, 39, 0.08)",
  colorSplit: "rgba(17, 24, 39, 0.08)",
  colorPrimaryBg: "rgba(37, 99, 235, 0.08)",
  colorPrimaryBgHover: "rgba(37, 99, 235, 0.14)",
  boxShadowSecondary: "0 12px 32px rgba(17, 24, 39, 0.12)",
};

const darkTokens = {
  ...sharedTokens,
  ...stateDark,
  ...textTiersDark,
  colorPrimary: BLUE_DARK_SEED,
  colorInfo: BLUE_DARK_SEED,
  colorLink: BLUE_DARK_SEED,
  colorBgBase: "#0E1116",
  colorBgContainer: "#161B22",
  colorBgElevated: "#1E242E",
  colorBgLayout: "transparent",
  colorFillQuaternary: "rgba(240, 243, 248, 0.045)",
  colorFillTertiary: "rgba(240, 243, 248, 0.08)",
  colorTextBase: TEXT_DARK,
  colorBorder: "rgba(240, 243, 248, 0.16)",
  colorBorderSecondary: "rgba(240, 243, 248, 0.08)",
  colorSplit: "rgba(240, 243, 248, 0.08)",
  colorPrimaryBg: "rgba(107, 158, 255, 0.12)",
  colorPrimaryBgHover: "rgba(107, 158, 255, 0.20)",
  colorTextLightSolid: "#0E1116",
  boxShadowSecondary: "0 16px 40px rgba(0, 0, 0, 0.45)",
};

function AntdConfigProvider({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme();
  const locale = useLocale();
  const direction = getLangDir(locale);

  // SSR 首屏对齐 :root 的浅色基准；系统为暗色时，next-themes 内联脚本会在首帧前加上 html.dark，
  // globals.css 用 @media (prefers-color-scheme: dark) 兜住背景与静态变量，mount 后同步 AntD 暗色算法。
  const mounted = useMounted();
  const isDark = mounted ? resolvedTheme === "dark" : false;
  const algorithms = isDark ? [theme.darkAlgorithm] : [theme.defaultAlgorithm];
  const tokens = isDark ? darkTokens : lightTokens;

  return (
    <ConfigProvider
      direction={direction}
      button={{ autoInsertSpace: false }}
      theme={{
        hashed: false,
        algorithm: algorithms,
        token: tokens,
        components: {
          Layout: {
            headerBg: "transparent",
            bodyBg: "transparent",
          },
          Menu: {
            itemBg: "transparent",
            horizontalItemHoverColor: tokens.colorPrimary,
            horizontalItemSelectedColor: tokens.colorPrimary,
            horizontalItemBorderRadius: 6,
            itemBorderRadius: 6,
            itemSelectedColor: tokens.colorPrimary,
          },
          Segmented: {
            itemSelectedBg: tokens.colorBgContainer,
            itemSelectedColor: tokens.colorTextBase,
            trackBg: tokens.colorFillQuaternary,
            itemHoverBg: "transparent",
            borderRadius: 8,
            borderRadiusSM: 6,
          },
          Button: {
            primaryShadow: "none",
            defaultShadow: "none",
            colorPrimary: BLUE_LIGHT,
            colorPrimaryHover: isDark ? "#2C6AEB" : "#1D4ED8",
            colorPrimaryActive: isDark ? "#1D4ED8" : "#1E40AF",
            primaryColor: "#FFFFFF",
            fontWeight: 500,
          },
          Card: {
            colorBorderSecondary: tokens.colorBorderSecondary,
            borderRadiusLG: 12,
            headerFontSize: 15,
          },
          Input: {
            activeShadow: `0 0 0 3px ${tokens.colorPrimaryBg}`,
            activeBorderColor: tokens.colorPrimary,
            hoverBorderColor: tokens.colorBorder,
          },
          Tag: {
            borderRadiusSM: 6,
          },
          Modal: {
            borderRadiusLG: 12,
          },
        },
      }}>
      {/* 下移避开 56px 吸顶顶栏，防止全局提示遮挡导航 */}
      <App message={{ top: 64 }}>
        <AccentSync />
        <Layout style={{ minHeight: "100vh", background: "transparent", display: "flex", flexDirection: "column" }}>{children}</Layout>
      </App>
    </ConfigProvider>
  );
}

function AccentSync() {
  const { token } = theme.useToken();
  useEffect(() => {
    document.documentElement.style.setProperty("--accent", token.colorPrimary);
  }, [token.colorPrimary]);
  return null;
}
