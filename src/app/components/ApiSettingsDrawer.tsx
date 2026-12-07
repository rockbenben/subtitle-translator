"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Drawer, Spin } from "antd";
import { useTranslations } from "next-intl";
import { useTranslationContext } from "@/app/components/TranslationContext";
import { useIsMobile } from "@/app/hooks/useIsMobile";

// Lazy-load the full settings surface — heavy form + provider-specific sections.
// Same chunk-splitting benefit as the previous Advanced-tab dynamic import.
const TranslationSettings = dynamic(() => import("@/app/components/TranslationSettings"), {
  loading: () => (
    <div className="flex justify-center items-center py-20">
      <Spin size="large" />
    </div>
  ),
});

const GlossaryDrawer = dynamic(() => import("@/app/components/glossaryManager/GlossaryDrawer"), {
  loading: () => null,
});

/**
 * Right-side Drawers for translation configuration:
 * 1) Master-Detail TranslationSettings workbench (sidebar provider list, service config / global prompts tabs, pinned footer).
 * 2) Dedicated GlossaryDrawer (enable toggle, preset CRUD, term table, TSV import/export).
 *
 * destroyOnHidden=false on API settings keeps unsaved form edits across open/close cycles.
 * hasOpened* gates avoid requesting heavy drawer chunks on initial page load.
 */
const ApiSettingsDrawer = () => {
  const t = useTranslations("translation");
  const isMobile = useIsMobile();
  const { apiSettingsOpen, setApiSettingsOpen, glossaryOpen, setGlossaryOpen } = useTranslationContext();
  const [hasOpenedApi, setHasOpenedApi] = useState(false);
  if (apiSettingsOpen && !hasOpenedApi) {
    setHasOpenedApi(true);
  }

  // Track false -> true transitions so GlossaryDrawer remounts cleanly each time it opens
  // (re-reading targetLanguage and clearing search) while preserving close animation.
  const [hasOpenedGlossary, setHasOpenedGlossary] = useState(false);
  const [prevGlossaryOpen, setPrevGlossaryOpen] = useState(false);
  const [glossarySessionKey, setGlossarySessionKey] = useState(0);
  if (glossaryOpen !== prevGlossaryOpen) {
    setPrevGlossaryOpen(glossaryOpen);
    if (glossaryOpen) {
      setHasOpenedGlossary(true);
      setGlossarySessionKey((k) => k + 1);
    }
  }

  return (
    <>
      <Drawer
        title={t("translationServiceSettings")}
        open={apiSettingsOpen}
        onClose={() => setApiSettingsOpen(false)}
        size={isMobile ? "100vw" : "min(1040px, 92vw)"}
        styles={{
          header: isMobile ? { padding: "12px 16px" } : undefined,
          body: { padding: 0, display: "flex", flexDirection: "column", minHeight: 0 },
        }}
        destroyOnHidden={false}>
        {hasOpenedApi && <TranslationSettings />}
      </Drawer>
      {hasOpenedGlossary && <GlossaryDrawer key={glossarySessionKey} open={glossaryOpen} onClose={() => setGlossaryOpen(false)} />}
    </>
  );
};

export default ApiSettingsDrawer;
