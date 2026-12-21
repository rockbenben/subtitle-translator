"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button, Dropdown, Space } from "antd";
import { DownloadOutlined, DownOutlined, ReloadOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { exportTranslationFiles } from "@/app/hooks/translation/exportTranslationFiles";
import { useFileExport } from "@/app/hooks/useFileExport";
import { useResetOnSourceChange } from "@/app/hooks/useResetOnSourceChange";
import { useTranslationContext } from "./TranslationContext";
import { useLockExportFolder } from "./ExportFolder";
import styles from "./translationResultExport.module.css";

type ExportAction = () => Promise<void>;

export function useTranslationExport(locked: boolean, sourceText: string) {
  const { sourceLanguage, languageConfigVersion } = useTranslationContext();
  const saved = useRef(new Map<string, string>());
  const rememberSaved = (name: string, content: string) => saved.current.set(name, content);
  const wasSaved = ({ name, content }: { name: string; content: string }) => saved.current.get(name) === content;
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const clearFailed = () => setFailedIds([]);
  useLayoutEffect(() => { saved.current.clear(); }, [sourceText]);
  useResetOnSourceChange(sourceText, clearFailed);
  useResetOnSourceChange([sourceLanguage, languageConfigVersion].join("/"), clearFailed);

  const markFailed = (id: string) => setFailedIds((prev) => prev.includes(id) ? prev : [...prev, id]);
  const markSaved = (ids: string[]) => {
    if (!ids.length) return;
    setFailedIds((prev) => prev.filter((id) => !ids.includes(id)));
  };
  const exportFile = useFileExport();
  const saveCurrent = async (id: string | null, content: string, name: string, mimeType?: string) => {
    let failed = false;
    await exportFile(content, name, mimeType, undefined, () => { failed = true; });
    if (!failed) rememberSaved(name, content);
    if (id) {
      if (failed) markFailed(id);
      else markSaved([id]);
    }
  };

  const saveFiles = async (options: Parameters<typeof exportTranslationFiles>[0]) => {
    if (!options.entries.length) return;
    const failed = await exportTranslationFiles(options);
    for (const entry of options.entries) {
      if (!failed.includes(entry.id)) rememberSaved(entry.name, entry.content);
    }
    const ids = options.entries.map(({ id }) => id);
    setFailedIds((prev) => [...prev.filter((id) => !ids.includes(id)), ...failed]);
  };

  const [exporting, setExporting] = useState(false);
  useLockExportFolder(locked || exporting);

  const runExport = async (action: ExportAction) => {
    if (locked || exporting) return;
    setExporting(true);
    try {
      await action();
    } finally {
      setExporting(false);
    }
  };
  return { exporting, runExport, rememberSaved, wasSaved, failedIds, clearFailed, saveFiles, saveCurrent, markSaved, markFailed };
}

export function RetryFailedExports({ disabled, onRetry }: { disabled: boolean; onRetry: ExportAction }) {
  const tr = useTranslations("translation");
  return (
    <Button size="small" danger icon={<ReloadOutlined aria-hidden />} disabled={disabled} onClick={onRetry} className={styles.retry}>
      {tr("retryFailedExports")}
    </Button>
  );
}

type Props = {
  count: number;
  language?: string;
  zip: boolean;
  disabled: boolean;
  exporting: boolean;
  onCurrent: ExportAction;
  onAll: ExportAction;
};

export default function TranslationResultExport({ count, language, zip, disabled, exporting, onCurrent, onAll }: Props) {
  const t = useTranslations("common");
  const tr = useTranslations("translation");
  const busy = disabled || exporting;
  const button = (
    <Button
      size="small"
      type="primary"
      className={styles.single}
      disabled={busy}
      loading={exporting}
      icon={<DownloadOutlined aria-hidden />}
      onClick={count > 1 ? onAll : onCurrent}>
      {count > 1 ? tr("exportAllFile") : t("exportFile")}
      {count > 1 && <bdi> ({count}){zip && " · ZIP"}</bdi>}
    </Button>
  );
  if (count <= 1) return button;

  return (
    <Space.Compact size="small" className={styles.controls}>
      {button}
      <Dropdown
        trigger={["click"]}
        disabled={busy}
        autoFocus
        menu={{
          items: [{
            key: "current",
            label: <>{tr("exportCurrentLanguage")} · <bdi>{language}</bdi></>,
            onClick: onCurrent,
          }],
        }}>
        <Button
          type="primary"
          disabled={busy}
          aria-label={tr("exportOptions")}
          aria-haspopup="menu"
          title={tr("exportOptions")}
          icon={<DownOutlined aria-hidden />}
        />
      </Dropdown>
    </Space.Compact>
  );
}
