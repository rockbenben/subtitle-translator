"use client";

import { readTextFile } from "@/app/utils/readTextFile";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  Alert,
  App,
  Button,
  ConfigProvider,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
  type MenuProps,
} from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  HistoryOutlined,
  LeftOutlined,
  MoreOutlined,
  RightOutlined,
  SearchOutlined,
  SwapOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useFormatter, useTranslations } from "next-intl";
import {
  clearTranslationHistory,
  getTranslationHistorySaveStatus,
  importTranslationHistory,
  listTranslationHistory,
  readTranslationHistoryExport,
  readTranslationHistoryOutput,
  removeTranslationHistoryEntry,
  retryTranslationHistorySave,
  subscribeToTranslationHistorySaveStatus,
  type TranslationHistoryEntry,
  type TranslationHistoryOutputId,
  type TranslationHistoryTool,
} from "@/app/lib/storage/translationHistory";
import { useCopyToClipboard } from "@/app/hooks/useCopyToClipboard";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { detectSubtitleFormat } from "@/app/lib/translation/formats/subtitleDetection";
import { runOutput } from "@/app/lib/output";
import { describeExport, downloadFile, splitFileName } from "@/app/utils/fileUtils";
import { useTextStats } from "@/app/hooks/useTextStats";
import { previewDiff } from "@/app/components/diff/linePreview";
import { computeDiffAsync } from "@/app/components/diff/computeDiffAsync";
import type { DiffResult } from "@/app/components/diff/diffEngine";
import DiffPane, { type DiffPaneHandle } from "@/app/components/diff/DiffPane";
import styles from "./translationHistory.module.css";

const { Text } = Typography;

type ViewMode = "single" | "compare" | "diff";
type FilterMode = "all" | "comparable";

interface HistoryGroup {
  id: string;
  fileName?: string;
  sourceHash: string;
  targetLanguage: string;
  languageLabel: string;
  entries: TranslationHistoryEntry[];
  latestAt: number;
  hasDuplicateLabel: boolean;
}

interface SelectOption {
  value: number;
  label: string;
  disabled?: boolean;
}

function HistorySkeleton({ rows = 4, showTitle = false }: { rows?: number; showTitle?: boolean }) {
  return (
    <div className={styles.skeleton} aria-busy="true">
      {showTitle && <div className={styles.skeletonTitle} aria-hidden />}
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className={`${styles.skeletonLine}${i === rows - 1 ? ` ${styles.skeletonLineShort}` : ""}`}
        />
      ))}
    </div>
  );
}

function getOutputId(entry: TranslationHistoryEntry): TranslationHistoryOutputId {
  return entry.outputId ?? entry.id;
}

function getExportExtension(entry: TranslationHistoryEntry, output: string): string {
  const sourceName = entry.fileName?.split(/[/\\]/).pop() || "translated";
  const { ext } = splitFileName(sourceName);
  if (entry.tool === "json") return ".json";
  if (entry.tool === "subtitle") {
    const detected = detectSubtitleFormat(output.split(/\r\n?|\n/, 50));
    if (detected === "error") return /^\.(?:ass|ssa|srt|vtt|sbv|lrc)$/i.test(ext) ? ext : ".txt";
    return detected === "ass" && /^\[V4 Styles\]\s*$/im.test(output) ? ".ssa" : `.${detected}`;
  }
  return /^(?:\.mdx?|\.markdown)$/i.test(ext) ? ext : ".md";
}

function HistoryOutputCard({
  entry,
  output,
  slotBadge,
  label,
  modelLabel,
  elapsedText,
  compareOptions,
  onSelectEntry,
  onRemove,
}: {
  entry: TranslationHistoryEntry;
  output: string | null | undefined;
  slotBadge?: "A" | "B";
  label: string;
  modelLabel: string;
  elapsedText: string;
  compareOptions?: SelectOption[];
  onSelectEntry?: (id: number) => void;
  onRemove: (id: number) => Promise<void>;
}) {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const format = useFormatter();
  const { copyToClipboard } = useCopyToClipboard();
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>();

  async function exportOutput() {
    if (output == null) return;
    const sourceName = entry.fileName?.split(/[/\\]/).pop() || "translated";
    const { nameWithoutExt } = splitFileName(sourceName);
    const language = entry.targetLanguage.replace(/[^\w-]/g, "_") || "translation";
    const extension = getExportExtension(entry, output);
    const fileName = `${nameWithoutExt.replace(/[<>:"|?*]/g, "_")}.${language}${extension}`;
    setExporting(true);
    setNotice(undefined);
    try {
      const mimeType = entry.tool === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8";
      const result = await downloadFile(output, fileName, mimeType);
      setNotice({ text: describeExport(t, result) });
    } catch {
      setNotice({ text: t("exportFailed", { fileName }), failed: true });
    } finally {
      setExporting(false);
    }
  }

  const stats = useTextStats(output ?? "");
  const isMono = entry.tool === "json" || entry.tool === "subtitle";
  const preDir = entry.tool === "json" ? "ltr" : "auto";
  const preClass = `${styles.outputPre}${isMono ? ` ${styles.outputPreMono}` : ""}${entry.tool === "json" ? "" : " [unicode-bidi:plaintext]"}`;
  const isCompare = Boolean(compareOptions && onSelectEntry);

  return (
    <section className={styles.outputCard} aria-label={label}>
      {isCompare ? (
        <div className={styles.compareHeader}>
          {slotBadge && <span className={styles.slotBadge}>{slotBadge}</span>}
          <Select
            size="small"
            className={styles.headerSelect}
            aria-label={label}
            value={entry.id}
            showSearch={{ optionFilterProp: "label" }}
            options={compareOptions}
            onChange={onSelectEntry}
          />
          <div className={styles.outputActions}>
            <Tooltip title={t("copy")}>
              <Button
                size="small"
                type="text"
                icon={<CopyOutlined aria-hidden />}
                aria-label={t("copy")}
                disabled={output == null || !output.trim()}
                onClick={() => { if (output) void copyToClipboard(output); }}
              />
            </Tooltip>
            <Tooltip title={t("exportFile")}>
              <Button
                size="small"
                type="text"
                icon={<DownloadOutlined aria-hidden />}
                aria-label={t("exportFile")}
                disabled={output == null}
                loading={exporting}
                onClick={exportOutput}
              />
            </Tooltip>
            <Popconfirm title={tTranslation("translationHistoryRemove")} okText={t("remove")} cancelText={t("cancel")} onConfirm={() => onRemove(entry.id)}>
              <Tooltip title={t("remove")}>
                <Button type="text" size="small" danger icon={<DeleteOutlined aria-hidden />} aria-label={t("remove")} />
              </Tooltip>
            </Popconfirm>
          </div>
        </div>
      ) : (
        <div className={styles.outputHeader}>
          <div className={styles.outputTitleWrap}>
            <Text strong className="min-w-0 truncate"><bdi>{modelLabel}</bdi></Text>
            <span className={styles.outputMetaInline}>
              <span className="font-mono tabular-nums">{elapsedText}</span>
              <span>·</span>
              <span>{format.dateTime(entry.createdAt, { dateStyle: "medium", timeStyle: "short" })}</span>
            </span>
          </div>
          <div className={styles.outputActions}>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined aria-hidden />}
              disabled={output == null || !output.trim()}
              onClick={() => { if (output) void copyToClipboard(output); }}
            >
              {t("copy")}
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined aria-hidden />}
              disabled={output == null}
              loading={exporting}
              onClick={exportOutput}
            >
              {t("exportFile")}
            </Button>
            <Popconfirm title={tTranslation("translationHistoryRemove")} okText={t("remove")} cancelText={t("cancel")} onConfirm={() => onRemove(entry.id)}>
              <Button type="text" size="small" danger icon={<DeleteOutlined aria-hidden />} aria-label={t("remove")} />
            </Popconfirm>
          </div>
        </div>
      )}

      {notice && (
        <Text className="block px-3 pt-2 text-xs" aria-live="polite" type={notice.failed ? "danger" : "secondary"}>
          {notice.text}
        </Text>
      )}

      {output === undefined ? (
        <div className="p-4"><HistorySkeleton rows={4} /></div>
      ) : output === null ? (
        <div className="p-3"><Alert type="error" title={tTranslation("translationHistoryUnavailable")} /></div>
      ) : (
        <pre tabIndex={0} aria-label={label} dir={preDir} className={preClass}>
          {stats.displayText}
        </pre>
      )}

      {(typeof output === "string" || entry.status === "incomplete") && (
        <div className={styles.outputFooter}>
          <div>
            {entry.status === "incomplete" && (
              <Tag color="warning" style={{ margin: 0 }}>{tTranslation("translateDoneIncomplete")}</Tag>
            )}
          </div>
          {stats.isTooLong && <Tooltip title={t("readOnlyModeTooltip")}><span>{t("readOnlyMode")}</span></Tooltip>}
          {typeof output === "string" && (
            <span>{stats.totalLines.toLocaleString()} {t("lineLabel")} · {output.length.toLocaleString()} {t("charLabel")}</span>
          )}
        </div>
      )}
    </section>
  );
}

function HistoryDiffView({
  tool,
  compareAId,
  compareBId,
  optionsA,
  optionsB,
  onSelectA,
  onSelectB,
  textA,
  textB,
  isMobile,
}: {
  tool: TranslationHistoryTool;
  compareAId: number;
  compareBId: number;
  optionsA: SelectOption[];
  optionsB: SelectOption[];
  onSelectA: (id: number) => void;
  onSelectB: (id: number) => void;
  textA: string | null | undefined;
  textB: string | null | undefined;
  isMobile: boolean;
}) {
  const t = useTranslations("translation");
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [diffEntry, setDiffEntry] = useState<{
    textA: string;
    textB: string;
    tool: TranslationHistoryTool;
    result: DiffResult;
  } | null>(null);
  const [hunkSelection, setHunkSelection] = useState<{ diff: DiffResult | null; index: number }>({ diff: null, index: 0 });
  const diffPaneRef = useRef<DiffPaneHandle>(null);

  const diff = typeof textA === "string" && typeof textB === "string"
    && diffEntry?.textA === textA && diffEntry.textB === textB && diffEntry.tool === tool
    ? diffEntry.result
    : null;

  useEffect(() => {
    if (typeof textA !== "string" || typeof textB !== "string") return;
    const controller = new AbortController();
    void computeDiffAsync(
      textA,
      textB,
      {
        format: tool === "json" ? "json" : "plain",
        ignoreWhitespace: false,
        ignoreCase: false,
        charLevel: true,
      },
      controller.signal,
    ).then(
      (result) => {
        if (!controller.signal.aborted) {
          setDiffEntry({ textA, textB, tool, result: previewDiff(result) });
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [textA, textB, tool]);

  const hunkIdx = hunkSelection.diff === diff ? hunkSelection.index : 0;
  const activeHunkIndex = diff?.hunks.length ? Math.min(hunkIdx, diff.hunks.length - 1) : 0;
  const activeHunk = diff?.hunks[activeHunkIndex];

  function gotoHunk(index: number) {
    if (!diff?.hunks.length) return;
    const bounded = Math.max(0, Math.min(index, diff.hunks.length - 1));
    setHunkSelection({ diff, index: bounded });
    diffPaneRef.current?.scrollToHunk(diff.hunks[bounded].start);
  }

  const isIdentical = Boolean(diff && !diff.aborted && diff.hunks.length === 0);

  return (
    <div className={styles.diffCard}>
      <div className={styles.diffTopBar}>
        <div className={styles.compareSelector}>
          <span className={styles.slotBadge}>A</span>
          <Select
            size="small"
            className={styles.headerSelect}
            aria-label={t("translationHistoryRun", { number: 1 })}
            value={compareAId}
            showSearch={{ optionFilterProp: "label" }}
            options={optionsA}
            onChange={onSelectA}
          />
        </div>
        <div className={styles.compareSelector}>
          <span className={styles.slotBadge}>B</span>
          <Select
            size="small"
            className={styles.headerSelect}
            aria-label={t("translationHistoryRun", { number: 2 })}
            value={compareBId}
            showSearch={{ optionFilterProp: "label" }}
            options={optionsB}
            onChange={onSelectB}
          />
        </div>
      </div>

      {diff && !diff.aborted && !isIdentical && (
        <div className={styles.diffSummaryStrip}>
          <div className={styles.diffStats}>
            <span className={styles.diffStatAdd}>+{diff.stats.adds}</span>
            <span className={styles.diffStatDel}>-{diff.stats.dels}</span>
            <span className={styles.diffStatMod}>~{diff.stats.mods}</span>
          </div>
          <Flex component="label" align="center" gap={8} className="cursor-pointer">
            <Text type="secondary" className="text-xs">{t("translationHistoryDiffOnlyChanges")}</Text>
            <Switch size="small" checked={onlyChanges} onChange={setOnlyChanges} />
          </Flex>
        </div>
      )}

      {textA === undefined || textB === undefined || (typeof textA === "string" && typeof textB === "string" && !diff) ? (
        <div className="p-4"><HistorySkeleton rows={5} /></div>
      ) : textA === null || textB === null || !diff ? (
        <div className="p-3"><Alert type="error" showIcon title={t("translationHistoryUnavailable")} /></div>
      ) : diff.aborted ? (
        <div className="p-3"><Alert type="warning" showIcon title={t("translationHistoryDiffTooLarge")} /></div>
      ) : isIdentical ? (
        <div className="py-10">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("translationHistoryDiffIdentical")} />
        </div>
      ) : (
        <DiffPane
          ref={diffPaneRef}
          result={diff}
          diffOnly={onlyChanges}
          context={2}
          view={isMobile ? "unified" : "split"}
          activeHunk={activeHunk}
          activeHunkIndex={activeHunkIndex}
          onSelectHunk={gotoHunk}
          onPickHunk={(index) => setHunkSelection({ diff, index })}
          embedded
          hideHeader
          labels={{
            sideA: "A",
            sideB: "B",
            foldHidden: (count) => t("translationHistoryDiffCollapsed", { count }),
          }}
        />
      )}
    </div>
  );
}

export default function TranslationHistoryDrawer({
  tool,
  open,
  onClose,
}: {
  tool: TranslationHistoryTool;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const language = useTranslations("languages");
  const format = useFormatter();
  const { message, modal } = App.useApp();
  const { token } = theme.useToken();
  const { direction } = useContext(ConfigProvider.ConfigContext);
  const isMobile = useIsMobile();

  const [entries, setEntries] = useState<TranslationHistoryEntry[]>();
  const [error, setError] = useState(false);
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [selectedGroupId, setSelectedGroupId] = useState<string>();
  const [viewMode, setViewMode] = useState<ViewMode>("compare");
  const [singleId, setSingleId] = useState<number>();
  const [firstId, setFirstId] = useState<number>();
  const [secondId, setSecondId] = useState<number>();
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [transfer, setTransfer] = useState<"import" | "export" | "clear" | null>(null);
  const [outputs, setOutputs] = useState<Map<TranslationHistoryOutputId, string | null>>(() => new Map());
  const pendingOutputsRef = useRef(new Map<TranslationHistoryOutputId, Promise<string | undefined>>());
  const importInputRef = useRef<HTMLInputElement>(null);

  const saveStatus = useSyncExternalStore(
    subscribeToTranslationHistorySaveStatus,
    () => getTranslationHistorySaveStatus(tool),
    () => null,
  );

  const loadHistory = useCallback(async () => {
    try {
      const results = await listTranslationHistory(tool);
      setEntries(results);
      setError(false);
    } catch {
      setError(true);
    }
  }, [tool]);

  useEffect(() => {
    if (!open || saveStatus === "saving") return;
    let active = true;
    void listTranslationHistory(tool).then(
      (results) => {
        if (!active) return;
        setEntries(results);
        setError(false);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => { active = false; };
  }, [open, tool, saveStatus]);

  const formatModel = useCallback(({ provider, model }: TranslationHistoryEntry) => (
    model === undefined ? provider : `${provider} / ${model ?? tTranslation("serverSelectedModel")}`
  ), [tTranslation]);

  const formatElapsed = useCallback((elapsedMs: number) => (
    tTranslation("translationElapsed", { seconds: Math.round(elapsedMs / 10) / 100 })
  ), [tTranslation]);

  const groups = useMemo<HistoryGroup[]>(() => {
    if (!entries?.length) return [];
    const grouped = new Map<string, TranslationHistoryEntry[]>();
    for (const entry of entries) {
      const id = JSON.stringify([entry.fileName, entry.sourceHash, entry.targetLanguage]);
      const list = grouped.get(id);
      if (list) list.push(entry);
      else grouped.set(id, [entry]);
    }
    const labelCounts = new Map<string, number>();
    const raw = [...grouped.entries()].map(([id, groupEntries]) => {
      const head = groupEntries[0];
      const code = head.targetLanguage;
      const languageLabel = language.has(code) ? `${language(code)} (${code})` : code;
      const key = `${head.fileName ?? t("sourceArea")}::${languageLabel}`;
      labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
      return {
        id,
        fileName: head.fileName,
        sourceHash: head.sourceHash,
        targetLanguage: code,
        languageLabel,
        entries: groupEntries,
        latestAt: groupEntries[0].createdAt,
        labelKey: key,
      };
    });
    return raw.map(({ labelKey, ...rest }) => ({
      ...rest,
      hasDuplicateLabel: (labelCounts.get(labelKey) ?? 0) > 1,
    }));
  }, [entries, language, t]);

  const comparableCount = useMemo(
    () => groups.filter((group) => group.entries.length >= 2).length,
    [groups],
  );

  const effectiveFilterMode: FilterMode = filterMode === "comparable" && comparableCount === 0 ? "all" : filterMode;

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter((group) => {
      if (effectiveFilterMode === "comparable" && group.entries.length < 2) return false;
      if (!q) return true;
      const fileMatch = (group.fileName ?? t("sourceArea")).toLowerCase().includes(q);
      const langMatch = group.languageLabel.toLowerCase().includes(q) || group.targetLanguage.toLowerCase().includes(q);
      const modelMatch = group.entries.some((entry) => formatModel(entry).toLowerCase().includes(q));
      return fileMatch || langMatch || modelMatch;
    });
  }, [groups, effectiveFilterMode, search, t, formatModel]);

  const activeGroup = useMemo(() => {
    if (selectedGroupId) {
      const found = filteredGroups.find((g) => g.id === selectedGroupId) ?? groups.find((g) => g.id === selectedGroupId);
      if (found) return found;
    }
    return filteredGroups[0] ?? groups[0];
  }, [filteredGroups, groups, selectedGroupId]);

  const effectiveViewMode: ViewMode = activeGroup && activeGroup.entries.length >= 2 ? viewMode : "single";

  const activeSingleEntry = useMemo(() => {
    if (!activeGroup) return undefined;
    return activeGroup.entries.find((e) => e.id === singleId) ?? activeGroup.entries[0];
  }, [activeGroup, singleId]);

  const { compareA, compareB } = useMemo(() => {
    if (!activeGroup || activeGroup.entries.length < 2) {
      return { compareA: undefined, compareB: undefined };
    }
    const list = activeGroup.entries;
    const first = list.find((e) => e.id === firstId) ?? list[0];
    const alternatives = list.filter((e) => e.id !== first.id);
    const second = alternatives.find((e) => e.id === secondId)
      ?? alternatives.find((e) => e.provider !== first.provider || e.model !== first.model)
      ?? alternatives[0];
    return { compareA: first, compareB: second };
  }, [activeGroup, firstId, secondId]);

  const visibleOutputIds = useMemo(() => {
    const ids: TranslationHistoryOutputId[] = [];
    if (effectiveViewMode === "single" && activeSingleEntry) {
      ids.push(getOutputId(activeSingleEntry));
    } else if (effectiveViewMode !== "single") {
      if (compareA) ids.push(getOutputId(compareA));
      if (compareB) ids.push(getOutputId(compareB));
    }
    return ids;
  }, [effectiveViewMode, activeSingleEntry, compareA, compareB]);

  useEffect(() => {
    if (!open) return;
    const pendingOutputs = pendingOutputsRef.current;
    for (const id of visibleOutputIds) {
      if (outputs.has(id) || pendingOutputs.has(id)) continue;
      const request = readTranslationHistoryOutput(id).catch(() => undefined);
      pendingOutputs.set(id, request);
      void request.then((content) => {
        if (pendingOutputs.get(id) !== request) return;
        pendingOutputs.delete(id);
        setOutputs((prev) => {
          const next = new Map(prev);
          next.set(id, content ?? null);
          return next;
        });
      });
    }
  }, [open, visibleOutputIds, outputs]);

  async function handleRemove(id: number) {
    setError(false);
    try {
      await removeTranslationHistoryEntry(id);
      setEntries((previous) => previous?.filter((entry) => entry.id !== id));
    } catch {
      setError(true);
    }
  }

  async function handleClearAll() {
    if (!entries?.length) return;
    setTransfer("clear");
    setError(false);
    try {
      await clearTranslationHistory(tool);
      setEntries([]);
      pendingOutputsRef.current.clear();
      setOutputs(new Map());
      setSelectedGroupId(undefined);
      setMobileShowDetail(false);
      message.success(tTranslation("translationHistoryCleared"));
    } catch {
      setError(true);
    } finally {
      setTransfer(null);
    }
  }

  function confirmClearAll() {
    modal.confirm({
      title: tTranslation("translationHistoryClearConfirm"),
      okText: t("clearAll"),
      cancelText: t("cancel"),
      okButtonProps: { danger: true },
      onOk: handleClearAll,
    });
  }

  async function handleExportHistory() {
    if (!entries?.length) return;
    const fileName = `translation-history-${tool}.json`;
    setTransfer("export");
    try {
      const records = await readTranslationHistoryExport(entries);
      const type = "application/json;charset=utf-8";
      const value = { tool, records };
      const content = await runOutput({ name: "json", value, type });
      const result = await downloadFile(content, fileName, type);
      message.success(describeExport(t, result));
    } catch {
      message.error(t("exportFailed", { fileName }));
    } finally {
      setTransfer(null);
    }
  }

  async function handleImportHistory(file: File) {
    setTransfer("import");
    try {
      const result = await importTranslationHistory(tool, await readTextFile(file, { mode: "utf8" }));
      if (!result) {
        message.error(tTranslation("translationHistoryImportInvalid"));
        return;
      }
      message.success(tTranslation("translationHistoryImportResult", result));
      setError(false);
      await loadHistory();
    } catch {
      message.error(tTranslation("importSettingError"));
    } finally {
      setTransfer(null);
    }
  }

  function selectGroup(groupId: string) {
    setSelectedGroupId(groupId);
    setSingleId(undefined);
    setFirstId(undefined);
    setSecondId(undefined);
    if (isMobile) setMobileShowDetail(true);
  }

  function swapCompareEntries() {
    if (!compareA || !compareB) return;
    setFirstId(compareB.id);
    setSecondId(compareA.id);
  }

  const rootTokenVars = {
    "--th-add-bg": token.colorSuccessBg,
    "--th-add-border": token.colorSuccessBorder,
    "--th-add-text": token.colorSuccessText,
    "--th-del-bg": token.colorErrorBg,
    "--th-del-border": token.colorErrorBorder,
    "--th-del-text": token.colorErrorText,
    "--th-warn-bg": token.colorWarningBg,
    "--th-warn-text": token.colorWarningText,
  } as CSSProperties;

  const importDisabled = Boolean(transfer) || (!entries && !error);
  const title = tTranslation("translationHistory");
  const showDetailOnMobile = isMobile && (mobileShowDetail || groups.length <= 1);

  const headerMenuItems: MenuProps["items"] = [
    {
      key: "import",
      icon: <UploadOutlined aria-hidden />,
      label: tTranslation("translationHistoryImport"),
      disabled: importDisabled,
      onClick: () => { if (!importDisabled) importInputRef.current?.click(); },
    },
    {
      key: "export",
      icon: <DownloadOutlined aria-hidden />,
      label: tTranslation("translationHistoryExport"),
      disabled: !entries?.length || Boolean(transfer),
      onClick: () => { void handleExportHistory(); },
    },
    { type: "divider" },
    {
      key: "clear",
      icon: <DeleteOutlined aria-hidden />,
      label: t("clearAll"),
      danger: true,
      disabled: !entries?.length || Boolean(transfer),
      onClick: confirmClearAll,
    },
  ];

  const drawerExtra = (
    <>
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file && !importDisabled) void handleImportHistory(file);
        }}
      />
      <Dropdown trigger={["click"]} menu={{ items: headerMenuItems }}>
        <Button
          size="small"
          type="text"
          icon={<MoreOutlined aria-hidden />}
          aria-label={tTranslation("operation")}
          loading={Boolean(transfer)}
        />
      </Dropdown>
    </>
  );

  const compareSelectOptions = activeGroup?.entries.map((item) => ({
    value: item.id,
    label: `${formatModel(item)} · ${formatElapsed(item.elapsedMs)} · ${format.dateTime(item.createdAt, { dateStyle: "short", timeStyle: "short" })}`,
  })) ?? [];

  const optionsA = compareSelectOptions.map((opt) => ({
    ...opt,
    disabled: compareB ? opt.value === compareB.id : false,
  }));
  const optionsB = compareSelectOptions.map((opt) => ({
    ...opt,
    disabled: compareA ? opt.value === compareA.id : false,
  }));

  return (
    <Drawer
      title={
        <Space size="small" wrap>
          <HistoryOutlined aria-hidden />
          <span>{title}</span>
          {entries && entries.length > 0 && (
            <Tag style={{ margin: 0 }}>{tTranslation("translationHistoryCount", { count: entries.length })}</Tag>
          )}
        </Space>
      }
      extra={drawerExtra}
      placement={direction === "rtl" ? "left" : "right"}
      size={isMobile ? "100vw" : "min(1120px, 94vw)"}
      open={open}
      onClose={onClose}
      destroyOnHidden
      styles={{
        header: isMobile ? { padding: "12px 16px" } : undefined,
        body: { padding: 0, display: "flex", flexDirection: "column", minHeight: 0 },
      }}
    >
      <div className={styles.root} style={rootTokenVars}>
        {saveStatus === "unsaved" && (
          <Alert
            banner
            type="warning"
            showIcon
            title={tTranslation("translationHistoryUnsaved")}
            action={<Button size="small" onClick={() => retryTranslationHistorySave(tool)}>{tTranslation("translationHistoryRetrySave")}</Button>}
          />
        )}
        {error && <Alert banner type="error" showIcon title={tTranslation("translationHistoryUnavailable")} />}

        {!entries && !error ? (
          <div className="p-6"><HistorySkeleton showTitle rows={6} /></div>
        ) : entries && entries.length === 0 ? (
          <div className={styles.emptyWrap}>
            <div>
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tTranslation("translationHistoryEmpty")} />
              <Text type="secondary" className="text-xs">{tTranslation("translationHistoryLocal")}</Text>
            </div>
          </div>
        ) : entries && activeGroup && (
          <div className={styles.workbench}>
            {/* Left Master List */}
            {(!isMobile || !showDetailOnMobile) && (
              <aside className={styles.sidebar} aria-label={tTranslation("translationHistoryFileLanguage")}>
                <div className={styles.sidebarHeader}>
                  <Input
                    allowClear
                    size="small"
                    prefix={<SearchOutlined aria-hidden />}
                    placeholder={tTranslation("translationHistorySearch")}
                    aria-label={tTranslation("translationHistorySearch")}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {comparableCount > 0 && (
                    <div className={styles.filterRow}>
                      <button
                        type="button"
                        className={`${styles.filterPill}${effectiveFilterMode === "all" ? ` ${styles.filterPillActive}` : ""}`}
                        onClick={() => setFilterMode("all")}
                      >
                        {tTranslation("translationHistoryFilterAll")} ({groups.length})
                      </button>
                      <button
                        type="button"
                        className={`${styles.filterPill}${effectiveFilterMode === "comparable" ? ` ${styles.filterPillActive}` : ""}`}
                        onClick={() => setFilterMode("comparable")}
                      >
                        {tTranslation("translationHistoryFilterComparable")} ({comparableCount})
                      </button>
                    </div>
                  )}
                </div>

                <div className={styles.groupList} role="list" aria-label={tTranslation("translationHistoryFileLanguage")}>
                  {filteredGroups.length === 0 ? (
                    <div className="py-8">
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("noMatchFound")} />
                    </div>
                  ) : (
                    filteredGroups.map((group) => {
                      const isActive = group.id === activeGroup.id;
                      const distinctModels = [...new Set(group.entries.map(formatModel))];
                      const modelSummary = distinctModels.length > 2
                        ? `${distinctModels.slice(0, 2).join(" · ")} +${distinctModels.length - 2}`
                        : distinctModels.join(" · ");
                      return (
                        <button
                          key={group.id}
                          type="button"
                          role="listitem"
                          aria-current={isActive ? "true" : undefined}
                          className={`${styles.groupItem}${isActive ? ` ${styles.groupItemActive}` : ""}`}
                          onClick={() => selectGroup(group.id)}
                        >
                          <div className={styles.groupTitleRow}>
                            <span className={styles.groupName}>
                              <bdi>{group.fileName ?? t("sourceArea")}</bdi>
                            </span>
                            {group.entries.length >= 2 && (
                              <span className={styles.groupCountPill}>
                                {tTranslation("translationHistoryRunCount", { count: group.entries.length })}
                              </span>
                            )}
                          </div>
                          <div className={styles.groupMetaRow}>
                            <span className={styles.groupLang}>
                              {group.languageLabel}
                              {group.hasDuplicateLabel ? ` · #${group.sourceHash.slice(0, 6)}` : ""}
                            </span>
                            <span className={styles.groupTime}>
                              {format.dateTime(group.latestAt, { dateStyle: "short", timeStyle: "short" })}
                            </span>
                          </div>
                          <div className={styles.groupModels}>
                            <bdi>{modelSummary}</bdi>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className={styles.sidebarFooter}>
                  {tTranslation("translationHistoryLocal")}
                </div>
              </aside>
            )}

            {/* Right Detail Stage */}
            {(!isMobile || showDetailOnMobile) && (
              <main className={styles.detail}>
                {isMobile && groups.length > 1 && (
                  <div className={styles.mobileBackBar}>
                    <Button
                      type="text"
                      size="small"
                      icon={direction === "rtl" ? <RightOutlined aria-hidden /> : <LeftOutlined aria-hidden />}
                      onClick={() => setMobileShowDetail(false)}
                    >
                      {tTranslation("translationHistoryBackToList")}
                    </Button>
                  </div>
                )}

                <div className={styles.detailHeader}>
                  <div className={styles.detailTitleGroup}>
                    <span className={styles.detailTitle}>
                      <bdi>{activeGroup.fileName ?? t("sourceArea")}</bdi>
                    </span>
                    <Tag style={{ margin: 0 }}>{activeGroup.languageLabel}</Tag>
                    {activeGroup.hasDuplicateLabel && (
                      <Text type="secondary" className="font-mono text-xs">#{activeGroup.sourceHash.slice(0, 8)}</Text>
                    )}
                  </div>
                  {activeGroup.entries.length >= 2 && (
                    <Space size="small">
                      {effectiveViewMode !== "single" && (
                        <Tooltip title={tTranslation("translationHistorySwap")}>
                          <Button
                            size="small"
                            type="text"
                            icon={<SwapOutlined aria-hidden />}
                            aria-label={tTranslation("translationHistorySwap")}
                            onClick={swapCompareEntries}
                          />
                        </Tooltip>
                      )}
                      <Segmented<ViewMode>
                        size="small"
                        value={effectiveViewMode}
                        onChange={setViewMode}
                        options={[
                          { value: "single", label: tTranslation("translationHistoryViewSingle") },
                          { value: "compare", label: tTranslation("translationHistoryViewCompare") },
                          { value: "diff", label: tTranslation("translationHistoryViewDiff") },
                        ]}
                      />
                    </Space>
                  )}
                </div>

                <div className={styles.detailBody}>
                  {effectiveViewMode === "single" && activeSingleEntry && (
                    <>
                      {activeGroup.entries.length >= 2 && (
                        <div className={styles.runPills} role="tablist" aria-label={tTranslation("translationHistoryFileLanguage")}>
                          {activeGroup.entries.map((entry) => {
                            const selected = entry.id === activeSingleEntry.id;
                            return (
                              <button
                                key={entry.id}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                className={`${styles.runPill}${selected ? ` ${styles.runPillActive}` : ""}`}
                                onClick={() => setSingleId(entry.id)}
                              >
                                <span className={styles.runPillLabel}><bdi>{formatModel(entry)}</bdi></span>
                                <span className={styles.runPillElapsed}>{formatElapsed(entry.elapsedMs)}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <HistoryOutputCard
                        key={activeSingleEntry.id}
                        entry={activeSingleEntry}
                        output={outputs.get(getOutputId(activeSingleEntry))}
                        label={formatModel(activeSingleEntry)}
                        modelLabel={formatModel(activeSingleEntry)}
                        elapsedText={formatElapsed(activeSingleEntry.elapsedMs)}
                        onRemove={handleRemove}
                      />
                    </>
                  )}

                  {effectiveViewMode === "compare" && compareA && compareB && (
                    <div className={styles.compareGrid}>
                      <HistoryOutputCard
                        key={`A-${compareA.id}`}
                        entry={compareA}
                        output={outputs.get(getOutputId(compareA))}
                        slotBadge="A"
                        label={`${tTranslation("translationHistoryRun", { number: 1 })} · ${formatModel(compareA)}`}
                        modelLabel={formatModel(compareA)}
                        elapsedText={formatElapsed(compareA.elapsedMs)}
                        compareOptions={optionsA}
                        onSelectEntry={setFirstId}
                        onRemove={handleRemove}
                      />
                      <HistoryOutputCard
                        key={`B-${compareB.id}`}
                        entry={compareB}
                        output={outputs.get(getOutputId(compareB))}
                        slotBadge="B"
                        label={`${tTranslation("translationHistoryRun", { number: 2 })} · ${formatModel(compareB)}`}
                        modelLabel={formatModel(compareB)}
                        elapsedText={formatElapsed(compareB.elapsedMs)}
                        compareOptions={optionsB}
                        onSelectEntry={setSecondId}
                        onRemove={handleRemove}
                      />
                    </div>
                  )}

                  {effectiveViewMode === "diff" && compareA && compareB && (
                    <HistoryDiffView
                      tool={tool}
                      compareAId={compareA.id}
                      compareBId={compareB.id}
                      optionsA={optionsA}
                      optionsB={optionsB}
                      onSelectA={setFirstId}
                      onSelectB={setSecondId}
                      textA={outputs.get(getOutputId(compareA))}
                      textB={outputs.get(getOutputId(compareB))}
                      isMobile={isMobile}
                    />
                  )}
                </div>
              </main>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}
