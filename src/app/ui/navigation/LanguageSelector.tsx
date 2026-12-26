"use client";
import React, { useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button, Dropdown, Input, Drawer, Row, Col, theme, Grid } from "antd";
import { TranslationOutlined, CheckOutlined } from "@ant-design/icons";
import { useLocale, useTranslations } from "next-intl";
import { getLangDir } from "rtl-detect";
import { routing } from "@/i18n/routing";
import { LOCALE_STORAGE_KEY } from "@/app/localeRedirect";
import { getHreflang, getHtmlLang } from "@/app/lib/toolRegistry";

// ============ 语言配置 ============

/**
 * 语言名称表。【键序 = 选择器里的展示顺序】，但「展示哪些」由 routing.locales 决定
 * —— 见下面的 LANGUAGES。新增语言只改 routing.ts + 这里的名称。
 */
const LABELS: Record<string, string> = {
  zh: "中文",
  en: "English",
  es: "Español",
  hi: "हिन्दी",
  ar: "العربية",
  pt: "Português",
  fr: "Français",
  de: "Deutsch",
  ja: "日本語",
  ko: "한국어",
  ru: "Русский",
  vi: "Tiếng Việt",
  th: "ไทย",
  tr: "Türkçe",
  "zh-hant": "繁體中文",
  bn: "বাংলা",
  id: "Bahasa Indonesia",
  it: "Italiano",
  hu: "Magyar",
};

/**
 * 实际展示的语言 = LABELS 里【且】routing.locales 里有的。
 *
 * ⚠ 这份列表【必须】跟着 routing.locales 走，不能自己写死一份：单语言/语种子集
 *   构建（scripts/buildWithLang.js）只产出其中一个 locale 的路由，而写死的列表照样
 *   把全量语种都列出来 —— 点子集外的任何一个都落到没构建出来的路由上。
 *   同一份派生写法 img-prompt 的 ui/navigation/config.ts 已经在用。
 */
const LANGUAGES = Object.keys(LABELS)
  .filter((key) => (routing.locales as readonly string[]).includes(key))
  .map((key) => {
    const label = LABELS[key];
    const hreflang = getHreflang(key);
    const htmlLang = getHtmlLang(key);
    const searchText = [label, key, hreflang, htmlLang].join("\n").toLowerCase();
    return { key, label, hreflang, htmlLang, direction: getLangDir(key), searchText };
  });

// ============ 组件 ============

export function LanguageSelector() {
  const router = useRouter();
  const pathname = usePathname();
  const locale = useLocale();
  const t = useTranslations();
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;

  const triggerRef = useRef<HTMLAnchorElement | HTMLButtonElement>(null);
  const [langOpen, setLangOpen] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [urlSuffix, setUrlSuffix] = useState("");
  const isRtl = getLangDir(locale) === "rtl";

  const currentLanguage = LANGUAGES.find((l) => l.key === locale)?.label || "English";

  const handleOpenChange = (nextOpen: boolean) => {
    setLangOpen(nextOpen);
    // usePathname omits query flags such as ?huginn and the fragment.
    // Snapshot both on open so native links and router.push share the same URL.
    if (nextOpen) setUrlSuffix(window.location.search + window.location.hash);
    else setLangQuery("");
  };

  const query = langQuery.trim().toLowerCase();
  const filteredLanguages = query ? LANGUAGES.filter((lang) => lang.searchText.includes(query)) : LANGUAGES;

  const buildTargetPath = (key: string) => pathname.replace(/^\/[a-z]{2}(-[a-z]+)?(?=\/|$)/, `/${key}`) + urlSuffix;

  const handleLanguageChange = (key: string, targetPath: string) => {
    // 记住显式选择：裸域名根页/404 的落点脚本优先读它，不再按浏览器偏好猜。
    // 没有这一层的话，用户切到英文、下次打开裸域名又被甩回浏览器语言 —— 站点
    // 会跟用户对着干。无痕模式下 setItem 会抛，吞掉即可（退化成按浏览器偏好）。
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, key);
    } catch {}
    if (key === locale) return;
    router.push(targetPath);
  };

  const renderLanguageList = () => (
    <>
      <Input
        allowClear
        aria-label={t("common.searchLanguage")}
        placeholder={t("common.searchLanguage")}
        prefix={<TranslationOutlined />}
        value={langQuery}
        autoFocus={isMobile ? false : langOpen}
        onChange={(e) => setLangQuery(e.target.value)}
        className="mb-2"
      />
      <div style={{ maxHeight: isMobile ? "60vh" : 360, overflowY: "auto", overflowX: "hidden", paddingBottom: 4 }}>
        <Row gutter={[8, 8]}>
          {filteredLanguages.map((lang) => {
            const selected = lang.key === locale;
            const targetPath = buildTargetPath(lang.key);
            return (
              <Col xs={24} sm={12} md={8} key={lang.key}>
                <Button
                  block
                  size={isMobile ? "middle" : "small"}
                  type={selected ? "primary" : "text"}
                  href={targetPath}
                  hrefLang={lang.hreflang}
                  lang={lang.htmlLang}
                  aria-current={selected ? "page" : undefined}
                  style={{ justifyContent: "space-between", display: "flex", width: "100%", textAlign: "start" }}
                  onClick={(e: React.MouseEvent<HTMLElement>) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    handleLanguageChange(lang.key, targetPath);
                    handleOpenChange(false);
                  }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span dir={lang.direction}>{lang.label}</span>
                    <span dir="ltr" style={{ opacity: 0.7, marginInlineStart: 6 }}>
                      ({lang.key})
                    </span>
                  </span>
                  {selected && <CheckOutlined aria-hidden />}
                </Button>
              </Col>
            );
          })}
        </Row>
        {filteredLanguages.length === 0 && <div style={{ padding: 8, opacity: 0.45 }}>{t("common.noMatchFound")}</div>}
      </div>
    </>
  );

  // The custom Dropdown panel is not a Menu; Escape otherwise closes it
  // through rc-dropdown and leaves focus on BODY after destroying the input.
  // Restore only for explicit keyboard dismissal, never for outside clicks
  // or locale navigation, which have their own focus destinations.
  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    handleOpenChange(false);
    triggerRef.current?.focus();
  };
  const desktopPanel = (
    <div
      onKeyDownCapture={handlePanelKeyDown}
      style={{
        width: 600,
        maxWidth: "90vw",
        padding: 16,
        backgroundColor: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
      }}>
      {renderLanguageList()}
    </div>
  );

  // 触发按钮两个分支共用同一份，语言名显隐交给 CSS（globals.css 的 `.lang-btn`）——
  // 交给 isMobile 的话静态 HTML 永远出移动分支，hydrate 后桌面才补上语言名，头部会抖。
  // isMobile 只留面板形态（Drawer / Dropdown）的选择，那要点开才可见。
  const trigger = (
    <Button ref={triggerRef} aria-expanded={langOpen} className="lang-btn" type="text" icon={<TranslationOutlined />} aria-label={`${currentLanguage} · ${t("common.selectLanguage")}`} onClick={isMobile ? () => handleOpenChange(true) : undefined}>
      {currentLanguage}
    </Button>
  );

  return (
    <>
      {isMobile ? (
        <>
          {trigger}
          <Drawer title={t("common.selectLanguage")} placement="bottom" onClose={() => handleOpenChange(false)} open={langOpen} size="default" styles={{ body: { padding: 16 } }}>
            {renderLanguageList()}
          </Drawer>
        </>
      ) : (
        <Dropdown
          open={langOpen}
          onOpenChange={handleOpenChange}
          trigger={["click"]}
          destroyOnHidden
          arrow={{ pointAtCenter: true }}
          menu={{ items: [] }}
          popupRender={() => desktopPanel}
          placement={isRtl ? "bottomLeft" : "bottomRight"}>
          {trigger}
        </Dropdown>
      )}
    </>
  );
}
