"use client";

import React, { memo, useEffect, useState } from "react";
import { useMounted } from "@/app/hooks/useMounted";
import { usePathname } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Layout, Space, Button, Divider, Flex, Tooltip, Typography } from "antd";
import {
  GithubOutlined,
  MenuOutlined,
  SunOutlined,
  MoonOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { useTheme } from "next-themes";
import { useLocale, useTranslations } from "next-intl";
import { getLangDir } from "rtl-detect";
import { useNavGroups } from "@/app/components/projects";
import { groupOf, pathOf, type ToolKey } from "@/app/lib/toolRegistry";
import { isChineseLocale } from "@/app/utils";
import { feedbackHref } from "./config";
import { LanguageSelector } from "./LanguageSelector";
import { DesktopNav } from "./DesktopNav";

const { Header } = Layout;
const CommandPalette = dynamic(() => import("./CommandPalette").then((module) => module.CommandPalette));
const MobileNavDrawer = dynamic(() => import("./MobileNavDrawer"), { ssr: false });

const iconStyle = { fontSize: 18 };

/**
 * 路径到 GitHub 仓库映射
 * Path to GitHub repository mapping
 */
const PATH_TO_GITHUB_MAP: Record<string, string> = {
  "subtitle-translator": "https://github.com/rockbenben/subtitle-translator",
  "json-translate": "https://github.com/rockbenben/json-translate",
  "md-translator": "https://github.com/rockbenben/md-translator",
  "text-splitter": "https://github.com/rockbenben/text-splitter",
  "text-joiner": "https://github.com/rockbenben/text-joiner",
  "brace-expander": "https://github.com/rockbenben/brace-expander",
  "text-diff": "https://github.com/rockbenben/text-diff",
  "chinese-conversion": "https://github.com/rockbenben/chinese-conversion",
  "novel-processor": "https://github.com/rockbenben/novel-processor",
};

const DEFAULT_GITHUB = "https://github.com/rockbenben/web-tools-by-ai";

const getGithubInfo = (pathname: string): { url: string; repoName: string | null } => {
  const match = Object.entries(PATH_TO_GITHUB_MAP).find(([key]) => pathname.includes(key));
  if (!match) return { url: DEFAULT_GITHUB, repoName: null };
  return { url: match[1], repoName: match[0] };
};

const getCurrentMenuKey = (pathname: string): string => {
  const segments = pathname.split("/").filter(Boolean);
  return segments.length > 1 ? segments.slice(1).join("/") : "home";
};

export function Navigation({ standaloneTool }: { standaloneTool?: ToolKey }) {
  const navGroups = useNavGroups(standaloneTool);
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const locale = useLocale();
  const t = useTranslations();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [hasOpenedDrawer, setHasOpenedDrawer] = useState(false);
  // Mount on first use and keep the modal mounted to let its exit animation restore focus.
  const [paletteOpen, setPaletteOpen] = useState<boolean>();

  const mounted = useMounted();

  const isChinese = isChineseLocale(locale);
  const currentMenuKey = standaloneTool ? pathOf(standaloneTool) : getCurrentMenuKey(pathname);
  const { url: githubLink, repoName } = getGithubInfo(currentMenuKey);
  const homeLabel = standaloneTool ? t(`tools.${standaloneTool}.title`) : "ToolsByAI";

  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    setDrawerOpen(false);
    if (paletteOpen) setPaletteOpen(false);
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const drawerSide = getLangDir(locale) === "rtl" ? "right" : "left";

  const handleThemeToggle = () => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  };

  // SSR 按浅色基准渲染 MoonOutlined（点击可切暗色），mounted 后随实际 resolvedTheme 同步
  const themeIcon = mounted && resolvedTheme === "dark" ? <SunOutlined style={iconStyle} /> : <MoonOutlined style={iconStyle} />;

  return (
    <>
      <Header className="site-header" style={{ padding: 0, height: 56, lineHeight: "normal" }}>
        <Flex className="site-header-inner" justify="space-between" align="center">
          <Flex align="center" className="nav-left" style={{ flex: 1, minWidth: 0 }}>
            <Button
              className="nav-burger"
              type="text"
              icon={<MenuOutlined style={iconStyle} />}
              onClick={() => {
                setHasOpenedDrawer(true);
                setDrawerOpen(true);
              }}
              aria-label={t("common.openNavigation")}
            />

            <Link
              href={`/${locale}`}
              prefetch={standaloneTool ? false : undefined}
              className="font-display nav-brand"
              aria-label={standaloneTool ? homeLabel : undefined}
              title={homeLabel}>
              <span
                aria-hidden
                className="nav-brand-mark"
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  background: "var(--accent)",
                  color: "#ffffff",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <rect x="2" y="2" width="5" height="5" rx="1" fill="currentColor" />
                  <rect x="9" y="2" width="5" height="5" rx="1" fill="currentColor" fillOpacity="0.65" />
                  <rect x="2" y="9" width="5" height="5" rx="1" fill="currentColor" fillOpacity="0.65" />
                  <rect x="9" y="9" width="5" height="5" rx="1" fill="currentColor" />
                </svg>
              </span>
              {!standaloneTool && <span className="nav-brand-name">{homeLabel}</span>}
            </Link>

            <DesktopNav
              key={`${pathname}:${drawerOpen || paletteOpen}`}
              groups={navGroups}
              currentKey={currentMenuKey}
              currentGroup={standaloneTool && groupOf(standaloneTool)}
              label={t("common.primaryNav")}
            />
          </Flex>

          <Space className="nav-actions" size="small" separator={<Divider orientation="vertical" style={{ margin: 0, height: 18 }} />}>
            <Button
              type="text"
              className="nav-search-btn"
              icon={<SearchOutlined aria-hidden />}
              onClick={() => setPaletteOpen(true)}
              aria-label={t("common.search")}
              aria-keyshortcuts="Control+k Meta+k /">
              <Space className="nav-search-label" size={4}>
                {t("common.search")}
                <Typography.Text keyboard aria-hidden>/</Typography.Text>
              </Space>
            </Button>

            <Space size={2}>
              <LanguageSelector />
              <Tooltip title={t("common.toggleTheme")}>
                <Button type="text" icon={themeIcon} onClick={handleThemeToggle} aria-label={t("common.toggleTheme")} />
              </Tooltip>
              <Tooltip title={repoName ? `${t("common.viewOnGitHub")} · ${repoName}` : t("common.viewOnGitHub")}>
                <Button type="text" href={githubLink} target="_blank" rel="noopener noreferrer" icon={<GithubOutlined style={iconStyle} aria-hidden />} aria-label={t("common.viewOnGitHub")} />
              </Tooltip>
            </Space>
          </Space>
        </Flex>
      </Header>

      {hasOpenedDrawer && (
        <MobileNavDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          placement={drawerSide}
          title={t("common.primaryNav")}
          navGroups={navGroups}
          currentMenuKey={currentMenuKey}
          currentGroup={standaloneTool && groupOf(standaloneTool)}
          feedbackHrefUrl={feedbackHref(locale, Boolean(standaloneTool))}
          feedbackLabel={t("feedback.feedback1")}
          isChinese={isChinese}
        />
      )}

      {paletteOpen !== undefined && (
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} standaloneTool={standaloneTool} />
      )}
    </>
  );
}

export default memo(Navigation);
