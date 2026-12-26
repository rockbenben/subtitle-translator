"use client";

import { Button, Flex, Switch, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { shouldZip } from "@/app/hooks/translation/batchZip";
import { useTranslationContext } from "./TranslationContext";
import ToggleRow from "./styled/ToggleRow";

type Tool = "json-translate" | "md-translator" | "subtitle-translator";

export function useExportOptions(tool: Tool, files: number, languages: number, versions = 1, batch = files > 1) {
  const [zip, setZip] = useLocalStorage(tool + "-zipMultiLanguage", false);
  const [batchZip, setBatchZip] = useLocalStorage(tool + "-batchZip", false);
  const zipPreferred = batch ? batchZip : zip;
  const count = Math.max(files, 1) * languages * versions;
  return {
    batch, count,
    zipPreferred,
    zipFor: (outputs: number) => shouldZip(outputs, zipPreferred),
    setZip: batch ? setBatchZip : setZip,
  };
}

export function TranslationExportOptions({ options, disabled, className }: { className?: string; options: ReturnType<typeof useExportOptions>; disabled: boolean }) {
  const t = useTranslations("translation");
  const { pendingBatchExportCount, retryBatchExport } = useTranslationContext();
  if (!options.batch && options.count <= 1) return null;
  return (
    <Flex className={className} vertical gap={8} style={{ width: "100%", overflowWrap: "anywhere" }}>
      {options.batch && (
        <Typography.Text type="secondary" className="text-xs! tabular-nums">{t("batchAutoExport", { count: options.count })}</Typography.Text>
      )}
      {options.count > 1 && (
        <ToggleRow label={t("zipMultiLanguage")} tooltip={t("zipMultiLanguageTooltip")} disabled={disabled}>
          <Switch size="small" checked={options.zipPreferred} onChange={options.setZip} disabled={disabled} aria-label={t("zipMultiLanguage")} />
        </ToggleRow>
      )}
      {options.batch && pendingBatchExportCount > 0 && (
        <Button
          danger
          block
          icon={<ReloadOutlined aria-hidden />}
          className="tabular-nums"
          style={{ height: "auto", whiteSpace: "normal", overflowWrap: "anywhere" }}
          disabled={disabled}
          onClick={() => retryBatchExport(options.zipPreferred)}>
          {t("retryExport")} ({pendingBatchExportCount})
        </Button>
      )}
    </Flex>
  );
}
