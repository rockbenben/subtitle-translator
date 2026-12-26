"use client";

import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";
import { ConfigProvider, App, theme, Layout } from "antd";
import type { Locale } from "antd/es/locale";
import { ReactNode, useEffect } from "react";
import { useMounted } from "@/app/hooks/useMounted";
import { useLocale } from "next-intl";
import { getLangDir } from "rtl-detect";
import { antdThemeFor, ANTD_CSS_VAR_KEY } from "./antdTheme";

type ThemesProviderProps = { children: ReactNode; antdLocale?: Locale };

export default function ThemesProvider({ children, antdLocale }: ThemesProviderProps) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem>
      <AntdConfigProvider antdLocale={antdLocale}>{children}</AntdConfigProvider>
    </NextThemesProvider>
  );
}

function AntdConfigProvider({ children, antdLocale }: ThemesProviderProps) {
  const { resolvedTheme } = useTheme();
  const locale = useLocale();
  const direction = getLangDir(locale);

  // 静态 CSS 通过 html.light / html.dark 在 hydration 前选色。这里继续为 useToken
  // 等消费者计算实际主题，首个 React render 与预渲染 HTML 对齐。
  const mounted = useMounted();
  const config = {
    ...antdThemeFor(mounted && resolvedTheme === "dark"),
    cssVar: { key: ANTD_CSS_VAR_KEY },
    zeroRuntime: true,
  };

  return (
    <ConfigProvider locale={antdLocale} direction={direction} button={{ autoInsertSpace: false }} theme={config}>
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
