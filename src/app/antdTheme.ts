import { theme, type ThemeConfig } from "antd";

export const ANTD_CSS_VAR_KEY = "tools-antd";

/* ─────────────────────────────────────────────────────────────
   Craft Studio (Scheme A) — Daylight Studio & Obsidian Studio.
   构建期提取与 ConfigProvider 共用同一套 token。globals.css 保留页面级变量，
   AccentSync 负责将当前算法派生出的 colorPrimary 同步给页面。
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
  colorBgSpotlight: "#2B3340",
  colorLinkHover: "#87ACE8",
  colorLinkActive: "#5E89DC",
  boxShadowSecondary: "0 16px 40px rgba(0, 0, 0, 0.45)",
};

export function antdThemeFor(isDark: boolean): ThemeConfig {
  const tokens = isDark ? darkTokens : lightTokens;

  return {
    hashed: false,
    algorithm: isDark ? [theme.darkAlgorithm] : [theme.defaultAlgorithm],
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
        ...(isDark
          ? {
              dangerColor: "#0E1116",
              defaultActiveColor: "#5E89DC",
              defaultActiveBorderColor: "#5E89DC",
            }
          : {
              colorPrimary: BLUE_LIGHT,
              colorPrimaryHover: "#1D4ED8",
              colorPrimaryActive: "#1E40AF",
            }),
        primaryColor: "#FFFFFF",
        fontWeight: 500,
      },
      Switch: {
        colorPrimary: BLUE_LIGHT,
        colorPrimaryHover: isDark ? "#2C6AEB" : "#1D4ED8",
      },
      Card: {
        colorBorderSecondary: tokens.colorBorderSecondary,
        borderRadiusLG: 12,
        headerFontSize: 14,
        headerHeight: 46,
        headerPadding: 16,
        bodyPadding: 16,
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
  };
}
