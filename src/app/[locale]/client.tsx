"use client";

import React from "react";
import { VideoCameraOutlined } from "@ant-design/icons";
import SubtitleTranslator from "./SubtitleTranslator";
import { useTranslations, useLocale } from "next-intl";
import { TranslationProvider } from "@/app/components/TranslationContext";
import { getDocUrl } from "@/app/utils";
import ToolPage from "@/app/components/styled/ToolPage";
import ApiSettingsDrawer from "@/app/components/ApiSettingsDrawer";
import TranslationHistory from "@/app/components/TranslationHistory";

const ClientPage = () => {
  const tSubtitle = useTranslations("SubtitleTranslator");
  const locale = useLocale();
  const userGuideUrl = getDocUrl("guide/translation/subtitle-translator/index.html", locale);

  return (
    <TranslationProvider isSubtitle>
      <ToolPage showExportFolder icon={<VideoCameraOutlined />} toolKey="subtitleTranslator" description={tSubtitle("clientDescription")} guideUrl={userGuideUrl} extra={<TranslationHistory tool="subtitle" />}>
        <SubtitleTranslator />
      </ToolPage>
      <ApiSettingsDrawer />
    </TranslationProvider>
  );
};

export default ClientPage;
