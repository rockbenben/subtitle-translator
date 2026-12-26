import type { Viewport } from "next";
import { Fragment_Mono, Schibsted_Grotesk } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations } from "next-intl/server";
import ThemesProvider from "@/app/ThemesProvider";
import BackTop from "@/app/components/BackTop";
import { SiteFooter } from "@/app/components/SiteFooter";
import { Navigation } from "@/app/ui/navigation";
import { pickSharedMessages } from "@/app/lib/clientMessages";
import { loadAntdLocale } from "@/app/lib/antdLocale";
import type { ToolKey } from "@/app/lib/toolRegistry";

const fontGrotesk = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "PingFang SC", "Microsoft YaHei", "sans-serif"],
});
const fontMono = Fragment_Mono({ subsets: ["latin"], weight: "400", variable: "--font-mono", display: "swap" });

export const siteFontClassName = `${fontGrotesk.variable} ${fontMono.variable}`;

export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7f9" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1116" },
  ],
};

export async function SiteFrame({ locale, standaloneTool, children }: {
  locale: string;
  standaloneTool?: ToolKey;
  children: React.ReactNode;
}) {
  const [all, t, antdLocale] = await Promise.all([
    getMessages({ locale }) as Promise<Record<string, unknown>>,
    getTranslations({ locale, namespace: "common" }),
    loadAntdLocale(locale),
  ]);

  return (
    <NextIntlClientProvider messages={pickSharedMessages(all)}>
      <ThemesProvider antdLocale={antdLocale}>
        <a href="#main-content" className="skip-link">
          {t("skipToContent")}
        </a>
        <Navigation standaloneTool={standaloneTool} />
        <main id="main-content" className="site-main" tabIndex={-1}>
          {children}
        </main>
        <SiteFooter locale={locale} standaloneTool={standaloneTool} />
        <BackTop />
      </ThemesProvider>
    </NextIntlClientProvider>
  );
}
