"use client";

import { useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { Button, Tooltip, theme } from "antd";
import { HistoryOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import {
  getTranslationHistorySaveStatus,
  subscribeToTranslationHistorySaveStatus,
  type TranslationHistoryTool,
} from "@/app/lib/storage/translationHistory";

const TranslationHistoryDrawer = dynamic(() => import("./TranslationHistoryDrawer"), {
  ssr: false,
});

export default function TranslationHistory({ tool, disabled = false }: { tool: TranslationHistoryTool; disabled?: boolean }) {
  const t = useTranslations("translation");
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);

  const saveStatus = useSyncExternalStore(
    subscribeToTranslationHistorySaveStatus,
    () => getTranslationHistorySaveStatus(tool),
    () => null,
  );

  const title = t("translationHistory");
  const triggerBtn = (
    <Button
      type="text"
      size="small"
      icon={<HistoryOutlined aria-hidden />}
      disabled={disabled || undefined}
      onClick={() => {
        setHasOpened(true);
        setOpen(true);
      }}
    >
      {title}
    </Button>
  );

  return (
    <>
      {saveStatus === "unsaved" ? (
        <Tooltip title={t("translationHistoryUnsaved")}>
          <span className="relative inline-flex">
            {triggerBtn}
            <span
              aria-hidden
              data-unsaved-indicator="true"
              style={{
                position: "absolute",
                top: 2,
                insetInlineEnd: 2,
                width: 6,
                height: 6,
                borderRadius: "9999px",
                background: token.colorWarning,
                pointerEvents: "none",
              }}
            />
          </span>
        </Tooltip>
      ) : (
        triggerBtn
      )}
      {hasOpened && <TranslationHistoryDrawer tool={tool} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}
