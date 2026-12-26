import React from "react";
import "@/app/antd.generated.css";
import "@/app/globals.css";
import { getLangDir } from "rtl-detect";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { hasLocale } from "next-intl";
import { notFound } from "next/navigation";
import { routing } from "@/i18n/routing";
import { SiteFrame, siteFontClassName, siteViewport } from "@/app/components/SiteFrame";
import { SITE_URL, getHtmlLang } from "@/app/lib/seo";

import TauriIntegration from "@/app/desktop/TauriIntegration";

type Props = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Metadata" });
  const title = t("title");
  const description = t("description");

  return {
    metadataBase: new URL(SITE_URL),
    title,
    description,
    icons: {
      icon: "/icon.png",
      apple: "/apple-icon.png",
    },
  };
}

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export const viewport = siteViewport;

export default async function LocaleLayout({ children, params }: Props) {
  // Ensure that the incoming `locale` is valid
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  // Enable static rendering
  setRequestLocale(locale);
  const direction = getLangDir(locale);

  return (
    <html lang={getHtmlLang(locale)} dir={direction} suppressHydrationWarning className={siteFontClassName}>
      <body>
        <SiteFrame locale={locale} standaloneTool="subtitleTranslator">
          <TauriIntegration />
          {children}
        </SiteFrame>
      </body>
    </html>
  );
}
