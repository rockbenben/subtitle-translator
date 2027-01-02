"use client";

import { run as extract } from "./extractTask";
import { useComputation, useComputationAction } from "@/app/hooks/useComputation";
import { run } from "./task";

import React, { useState, useMemo } from "react";
import { Card, Button, Typography, Form, Space, Dropdown, App, Tooltip, Segmented, Spin, Collapse, Alert, Tag, Input } from "antd";
import {
  FileTextOutlined,
  FormatPainterOutlined,
  GlobalOutlined,
  ImportOutlined,
  ControlOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  DownOutlined,
  QuestionCircleOutlined,
} from "@ant-design/icons";
import TranslationSettingsExport from "@/app/components/TranslationSettingsExport";
import { useTranslations } from "next-intl";
import { useCopyToClipboard } from "@/app/hooks/useCopyToClipboard";
import useFileUpload from "@/app/hooks/useFileUpload";
import { useResetOnSourceChange } from "@/app/hooks/useResetOnSourceChange";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { useDeferredTextStats, useTextStats } from "@/app/hooks/useTextStats";
import { useExportFilename } from "@/app/hooks/useExportFilename";
import { useRevealResult } from "@/app/hooks/useRevealResult";
import type { ReviewState } from "./BilingualReviewPanel";
import { mergeSubtitleEdits, renderReviewedSubtitle } from "./reviewedSubtitle";
import { buildReviewPairs, formatSubtitleDuration } from "./subtitleCues";
import { deriveBilingualControlsVisibility } from "./bilingualControls";

import { splitTextIntoLines, downloadFile, describeError, describeExport, getFileTypePresetConfig, joinLanguageCount } from "@/app/utils";
import {
  detectSubtitleFormat,
  normalizeSrtVariantTimecodes,
  getOutputFileExtension,
  filterSubLines,
  isAutoAssSource,
  ASS_STYLE_PRESETS,
  prepareSubtitleForTranslation,
  restoreSubtitleTags,
  finishSubtitleLines,
  appendBilingualSuffix,
  assembleSubtitleOutput,
  SUBTITLE_DEFAULTS,
  type BilingualFormat,
  type AssStyleConfig,
  type AssStylePreset,
} from "@/app/lib/translation/formats/subtitle";
import { LLM_MODELS } from "@/app/lib/translation";
import { delay } from "@/app/lib/translation/retry";
import LanguageSelector from "@/app/components/LanguageSelector";
import { useLanguageOptions } from "@/app/components/languages";
import ApiStatusBlock from "@/app/components/ApiStatusBlock";
import ContextTranslationBlock from "@/app/components/ContextTranslationBlock";
import TranslationRunProgress from "@/app/components/TranslationRunProgress";
import { createTranslationHistoryRecorder } from "@/app/lib/storage/translationHistory";
import { useTranslationContext } from "@/app/components/TranslationContext";
import StatsFooter from "@/app/components/StatsFooter";
import { TranslationExportOptions, useExportOptions } from "@/app/components/TranslationExportOptions";
import AdvancedTranslationSettings from "@/app/components/AdvancedTranslationSettings";
import TranslateFailurePanel from "@/app/components/TranslateFailurePanel";

import UploadSourceCard from "@/app/components/UploadSourceCard";
import styles from "./subtitleTranslator.module.css";

import dynamic from "next/dynamic";
import { RetryFailedExports, useTranslationExport } from "@/app/components/TranslationResultExport";
const AssStyleDrawer = dynamic(() => import("./AssStyleDrawer"), { ssr: false });
// Deferred panels: only mounted behind interaction gates (isTranslating /
// review-conditions / multiLangModalOpen), so their chunks stay off first load.
const BilingualReviewPanel = dynamic(() => import("./BilingualReviewPanel"), { ssr: false });
const MultiLanguageSettingsModal = dynamic(() => import("@/app/components/MultiLanguageSettingsModal"), {
  ssr: false,
  loading: () => (
    <div className="flex justify-center items-center py-20">
      <Spin size="large" />
    </div>
  ),
});

const { Text } = Typography;
const { TextArea } = Input;

const uploadFileTypes = getFileTypePresetConfig("subtitle");
type OutputView = "review" | "raw" | "extracted";

type SubtitleResult = {
  text: string;
  extension: string;
  language: string;
  input: Parameters<typeof assembleSubtitleOutput>[0];
  review: ReviewState;
  translatedOnly?: { text: string; extension: string };
  sourceName: string;
  multiLanguage: boolean;
  sourceText: string;
};

const renderResult = (result: SubtitleResult, pure = false) => {
  if (!result.review.edits.size) return pure && result.translatedOnly ? result.translatedOnly.text : result.text;
  return renderReviewedSubtitle(pure ? { ...result.input, isBilingual: false } : result.input, result.review.edits);
};

const pureMachineText = ({ input, text, translatedOnly }: Pick<SubtitleResult, "input" | "text" | "translatedOnly">) =>
  input.isBilingual ? translatedOnly?.text ?? assembleSubtitleOutput({ ...input, isBilingual: false }) : text;

const SubtitleTranslator = () => {
  const tSubtitle = useTranslations("SubtitleTranslator");
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");

  const { copyToClipboard } = useCopyToClipboard();
  const upload = useFileUpload("subtitle-translator");
  const {
    isFileProcessing,
    multipleFiles,
    readFile,
    sourceText,
    uploadMode,
    singleFileMode,
    setSingleFileMode,
  } = upload;
  const {
    exportSettings,
    importSettings,
    translationMethod,
    modelPending,
    getSelectedConfig,
    translateBatch,
    runTranslation,
    sourceLanguage,
    targetLanguage,
    targetLanguages,
    setTargetLanguages: updateTargetLanguages,
    useCache,
    setUseCache,
    removeChars,
    setRemoveChars,
    multiLanguageMode,
    setMultiLanguageMode,
    failedCount,
    failedLines,
    failedLangs,
    failedReason,
    clearFailures,
    hadRunFailures,
    runHadFailures,
    runRetry,
    isScopedRetry,
    getActiveTargetLangs,
    isTranslating,
    resetProgress,
    clearLiveLines,
    recordLiveLine,
    handleLanguageChange,
    handleSwapLanguages,
    isCancelRequested,
    isRunActiveOrStopped,
    retryCount,
    setRetryCount,
    requestTimeoutSec,
    setRequestTimeoutSec,
    runBatchTranslation,
    reportLangFailure,
    noteFileFailure,
    saveBatchFiles,
    continueAsBatch,
    getBatchSource,
    lockedBatchTemplate,
    isCarriedFile,
    onBatchChange,
    languageConfigVersion,
    preserveTargetResults,
  } = useTranslationContext();
  const translationModel = translationMethod === "qwenMt" ? getSelectedConfig().model : undefined;

  const { targetOptions } = useLanguageOptions();
  const { message } = App.useApp();

  const { deferredText: deferredSourceText, stats: sourceStats } = useDeferredTextStats(sourceText);
  const { exporting, runExport, wasSaved, rememberSaved, failedIds, clearFailed, markFailed, saveFiles, markSaved } = useTranslationExport(isTranslating, sourceText);

  const [exportMode, setExportMode] = useLocalStorage<"translatedOnly" | "bilingual" | "both">("subtitle-translator-exportMode", "translatedOnly");
  // bilingualOrder 标识双语拼接顺序:谁先呈现(SRT/VTT/ASS 多行 = 在上;LRC 行内 = 在前)
  // 默认译文在上:符合中外双语惯例(译文为主、较大、在上;原文较小在下)。
  type BilingualOrder = "originalFirst" | "translationFirst";
  const [bilingualOrder, setBilingualOrder] = useLocalStorage<BilingualOrder>("subtitle-translator-bilingualOrder", "translationFirst");
  const isOriginalFirst = bilingualOrder === "originalFirst";
  // SRT/VTT 双语输出格式选择,ASS=转换为 ASS(默认,保留旧行为),SRT=保留源格式叠两行
  // ASS/LRC 源文件忽略此选项(它们各自有专用的双语格式)
  const [bilingualFormat, setBilingualFormat] = useLocalStorage<BilingualFormat>("subtitle-translator-bilingualFormat", "ass");
  // key 带 -v2:结构从位置(top/bottom)改为角色(translation/original),旧存值形状不兼容,
  // 直接换 key 让旧值过期、回落到新默认(不写迁移垫片,符合项目"旧版过期"约定)。
  const [assStyle, setAssStyle] = useLocalStorage<AssStyleConfig>("subtitle-translator-assStyle-v2", ASS_STYLE_PRESETS.default);
  const [assPreset, setAssPreset] = useLocalStorage<AssStylePreset | "custom">("subtitle-translator-assPreset", "default");
  const safeAssPreset: AssStylePreset | "custom" = assPreset === "custom" || assPreset in ASS_STYLE_PRESETS ? assPreset : "default";
  // 自定义配置单独存:切到预设再切回「自定义」时恢复,避免一切换自定义就丢。
  const [assCustomStyle, setAssCustomStyle] = useLocalStorage<AssStyleConfig>("subtitle-translator-assCustomStyle", ASS_STYLE_PRESETS.default);
  // 单一入口:同步 config + preset;preset 为 custom 时把配置落进 customStyle。
  const handleAssChange = (cfg: AssStyleConfig, p: AssStylePreset | "custom") => {
    setAssStyle(cfg);
    setAssPreset(p);
    if (p === "custom") setAssCustomStyle(cfg);
  };
  // 原生 ASS 双语:false=逐行沿用源样式(默认);true=放弃源样式、用本工具预设重新排版。
  const [assNativeRebuild, setAssNativeRebuild] = useLocalStorage<boolean>("subtitle-translator-assNativeRebuild", false);
  // ASS 宽度自适应换行(#69):导出期按画面宽度/字号对超长 Dialogue 插 \N(优先
  // 标点断点、避头尾、尾行回拉)。只影响本工具生成头部的两条双语 ASS 路径;fit 行
  // 零改动。默认值与 CLI 同源(SUBTITLE_DEFAULTS)。刻意不进 AssStyleConfig ——
  // 它是导出行为不是样式,预设切换不该带走它。
  const [assAutoWrap, setAssAutoWrap] = useLocalStorage<boolean>("subtitle-translator-assAutoWrap", SUBTITLE_DEFAULTS.assAutoWrap);

  // 双语模式标志:exportMode 是 "bilingual" 或 "both" 时需要生成双语版本
  const needsBilingual = exportMode === "bilingual" || exportMode === "both";

  // 延迟大图与统计检视计算，避免粘贴大字幕时阻塞输入事件（改善 INP）。

  // 单文件文本格式检测（供预览标牌、结构检查、提取纯文本与单文件模式控制显隐使用）。
  const inspectionInput = useMemo(
    () => ({ source: uploadMode === "single" ? deferredSourceText : "" }), [uploadMode, deferredSourceText],
  );
  const { data: { sourceFileType, sourceInspection }, notice } = useComputation("subtitle", run, inspectionInput);
  const batchFileNames = useMemo(() => multipleFiles.map((f) => f.name), [multipleFiles]);

  // 未上传前在双语模式下预展示格式/ASS 样式入口；上传后按实际格式精准收口（批量模式检查全部文件）。
  const { showBilingualFormatChoice, showNativeRebuildChoice, showAssStyle } = deriveBilingualControlsVisibility({
    needsBilingual,
    bilingualFormat,
    assNativeRebuild,
    uploadMode: uploadMode === "multiple" ? "multiple" : "single",
    singleSourceFormat: sourceFileType,
    batchFileNames,
  });
  const [contextAware, setContextAware] = useLocalStorage("subtitle-translator-contextAware", SUBTITLE_DEFAULTS.contextAware); // 上下文感知翻译开关,默认值与 CLI 共用
  const options = useExportOptions("subtitle-translator", multipleFiles.length, multiLanguageMode ? targetLanguages.length : 1, exportMode === "both" ? 2 : 1, uploadMode === "multiple");
  const { zipFor, zipPreferred } = options;
  const [advancedOpen, setAdvancedOpen] = useLocalStorage<boolean>("subtitle-translator-advancedOpen", false);
  const [multiLangModalOpen, setMultiLangModalOpen] = useState(false);
  const [assStyleOpen, setAssStyleOpen] = useState(false);
  const assPreviewSourceSample = useMemo(() => {
    if (!assStyleOpen || !isAutoAssSource(sourceLanguage) || uploadMode !== "single" || !deferredSourceText) return undefined;
    const rawLines = splitTextIntoLines(deferredSourceText);
    const fileType = detectSubtitleFormat(rawLines);
    if (fileType === "error") return undefined;
    const lines = normalizeSrtVariantTimecodes(rawLines, fileType);
    return filterSubLines(lines, fileType, false).contentLines;
  }, [assStyleOpen, sourceLanguage, uploadMode, deferredSourceText]);
  // 提取出的纯文本预览 — 只在 SubtitleTranslator 和 MDTranslator 用,
  // 不应该污染 TranslationProvider 的共享 state。
  const [extractedText, setExtractedText] = useState("");
  const [results, setResults] = useState<Record<string, SubtitleResult>>({});
  const [selectedLanguage, setSelectedLanguage] = useState<string>();
  const preview = selectedLanguage ? results[selectedLanguage] : undefined;
  const availableLanguages = (multiLanguageMode ? targetLanguages : [targetLanguage]).filter((lang) => results[lang]);
  const resetResults = () => {
    setResults({});
    setSelectedLanguage(undefined);
  };
  useResetOnSourceChange(String(languageConfigVersion), () => {
    if (!preserveTargetResults && !onBatchChange) return resetResults();
    setResults(Object.fromEntries(availableLanguages.map((lang) => [lang, results[lang]])));
    if (!selectedLanguage || !availableLanguages.includes(selectedLanguage)) setSelectedLanguage(availableLanguages[0]);
  });

  const hasVisibleResult = Boolean(preview);
  const languageLabel = (lang: string) => targetOptions.find((option) => option.value === lang)?.label ?? lang;
  const { customFileName, setCustomFileName, generateFileName } = useExportFilename("subtitle-translator", getBatchSource);

  // 对照校对始终以原始单语译文为基准，双语文件的时间轴和样式可能已经改变。
  const { input, text = "", translatedOnly } = preview ?? {};
  const reviewText = useMemo(
    () => input ? pureMachineText({ input, text, translatedOnly }) : "",
    [input, text, translatedOnly],
  );
  const canReview = useMemo(() => Boolean(
    uploadMode === "single" && input && sourceText === preview?.sourceText && !isTranslating &&
    buildReviewPairs(sourceText, input.fileType, reviewText, input.fileType).length,
  ), [uploadMode, input, sourceText, preview?.sourceText, isTranslating, reviewText]);

  const [preferredView, setPreferredView] = useState<OutputView>("review");
  const effectiveView: OutputView =
    preferredView === "extracted" && extractedText
      ? "extracted"
      : preferredView === "raw" && hasVisibleResult
        ? "raw"
        : canReview
          ? "review"
          : hasVisibleResult
            ? "raw"
            : "extracted";

  // 有失败时不自动滚到结果：失败面板在结果上方，滚过去会把「哪几行失败 / 重试」
  // 挤出视野，让一次部分失败看起来像全成功。
  // 取消后保留进度条作为续跑凭据，不把用户带到可能存在的半成品结果上。
  const resultRef = useRevealResult(isTranslating, hasVisibleResult && !(failedCount > 0 || failedLangs.length > 0 || runHadFailures) && !isCancelRequested());

  useResetOnSourceChange(sourceText, () => setExtractedText(""));

  const effectiveTranslatedText = useMemo(
    () => effectiveView === "raw" && preview ? renderResult(preview) : "",
    [effectiveView, preview],
  );
  const extractedStats = useTextStats(extractedText);
  const resultStats = useTextStats(effectiveTranslatedText);

  const buildFiles = (result: SubtitleResult) => {
    const { sourceName, language, extension, multiLanguage, translatedOnly } = result;
    const nameFor = (ext: string) => generateFileName(sourceName, language, ext, multiLanguage);
    const current = {
      id: language + (result.input.isBilingual ? ".bilingual" : ".translatedOnly"),
      name: translatedOnly ? appendBilingualSuffix(nameFor(extension)) : nameFor(extension),
      content: renderResult(result),
      label: language + " · " + tSubtitle(result.input.isBilingual ? "bilingual" : "translatedOnly"),
    };
    if (!translatedOnly) return [current];
    return [{ id: language + ".translatedOnly", name: nameFor(translatedOnly.extension), content: renderResult(result, true), label: language + " · " + tSubtitle("translatedOnly") }, current];
  };

  // A mode change takes effect per language only when its result is replaced.
  React.useLayoutEffect(() => {
    if (isTranslating || !failedIds.length) return;
    const retired = Object.values(results)
      .filter((result) => !result.translatedOnly)
      .map(({ language, input }) => language + (input.isBilingual ? ".translatedOnly" : ".bilingual"))
      .filter((id) => failedIds.includes(id));
    if (!retired.length) return;
    markSaved(retired);
  }, [results, isTranslating, failedIds, markSaved]);

  const resultFiles = (languages: string[], ids?: string[]) =>
    languages.flatMap((lang) => buildFiles(results[lang]))
      .filter(({ id }) => !ids || ids.includes(id));

  const performTranslation = async (sourceText: string, fileNameSet?: string, fileIndex?: number, totalFiles?: number) => {
    const rawLines = splitTextIntoLines(sourceText);
    const detectedType = detectSubtitleFormat(rawLines);
    if (detectedType === "error") {
      message.error(tSubtitle("unsupportedSub"));
      noteFileFailure(fileNameSet);
      return;
    }
    // 非规范时间码(裸秒 / 省毫秒,可与规范 cue 混排)先归一成标准时间码,
    // 装配写回的物理行与 filterSubLines 看到的必须是同一份 —— 否则 cue 边界对不上。
    const fileType = detectedType;
    const lines = normalizeSrtVariantTimecodes(rawLines, fileType);

    // Get content lines and assContentStartIndex from filterSubLines (eliminates duplicate calculation)
    const { contentLines, contentIndices, assContentStartIndex } = filterSubLines(lines, fileType, exportMode !== "bilingual");

    // Early return if no content to translate
    if (contentLines.length === 0) {
      message.warning(tSubtitle("noExtractedText"));
      noteFileFailure(fileNameSet);
      return;
    }

    const targetLangs = getActiveTargetLangs();

    if (multiLanguageMode && targetLangs.length === 0) {
      message.error(tTranslation("noTargetLanguage"));
      noteFileFailure(fileNameSet);
      return;
    }

    if (uploadMode === "single" && !isScopedRetry()) resetResults();
    let activeLanguage = isScopedRetry() ? selectedLanguage : undefined;
    const fileName = fileNameSet || multipleFiles[0]?.name || "subtitle";
    const captureHistory = createTranslationHistoryRecorder("subtitle", sourceText);
    // 源文件物理扩展名:SSA 与 ASS 共用 "ass" 管线,导出时靠它回写 .ssa
    const dotIdx = fileName.lastIndexOf(".");
    const sourceExt = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : undefined;

    // ASS 覆盖标签、硬换行和原生 VTT 说话人标注在本地还原。
    const { cleanLines, tagMaps } = prepareSubtitleForTranslation(contentLines, fileType);

    // contentIndices 把每条 cue 文本行映射回源文件物理行 —— 失败面板要报的是
    // 用户在文件里能找到的行号,不是"第 N 条可译行"的序数。
    const sourceLineNumbers = contentIndices.map((index) => index + 1);

    // 跟踪当前文件是否有任何 lang 翻译失败;末尾合并到 failedFilesRef
    let hasFailedLang = false;
    // 批量多文件模式不挂载实时流，避免高速切文件反复清屏闪烁，也省去 ASS 逐行还原开销。
    const enableLiveStream = uploadMode === "single" && (totalFiles ?? 1) <= 1;

    for (const currentTargetLang of targetLangs) {
      // 取消刹车:translateBatch 的入口守卫本来也会把后续语言逐个抛掉(级联标记
      // → 下面 catch 静默 continue),在这里刹住只是不做那 N 次空转。
      if (isCancelRequested()) break;
      // 每个语言开始前清掉上一轮的实时行 —— 新一轮结果从空列表重新累积。
      if (enableLiveStream) clearLiveLines();
      const history = captureHistory();
      try {
        // Translate content using the specific target language
        // 软填(保留原文)槽位:removeChars 绝不能碰 —— 碰了就写出既非原文也非
        // 译文的东西,而失败面板同屏正说着"失败的行已保留原文"。
        // 规则与 CLI 共用同一份实现:lib/translation/softFill。
        const softFilled = new Set<number>();
        const rawTranslatedLines = await translateBatch(cleanLines, translationMethod, currentTargetLang, fileIndex, totalFiles, "subtitle", {
          contextAware,
          lineNumbers: sourceLineNumbers,
          fileName,
          collectSoftFilled: softFilled,
          onTiming: history.onTiming,
          // 实时逐行流:仅单文件模式启用。引擎每定稿一行就推一个事件，立即上屏。
          // 实时预览与导出共用标签还原，避免显示分段占位符。
          onLineTranslated: enableLiveStream
            ? (result) => {
                recordLiveLine(
                  tagMaps[result.index]
                    ? {
                        ...result,
                        original: contentLines[result.index] ?? result.original,
                        translation: restoreSubtitleTags([result.translation], [tagMaps[result.index]], fileType)[0],
                      }
                    : result,
                );
              }
            : undefined,
        });
        const { translatedLines, emptiedSlots } = finishSubtitleLines(rawTranslatedLines, { fileType, tagMaps, softFilled, removeChars });

        const input = {
          lines, contentIndices, contentLines, translatedLines, fileType, assContentStartIndex, tagMaps,
          isBilingual: needsBilingual, isOriginalFirst, bilingualFormat, assNativeRebuild, assStyle,
          sourceLanguage, exportLang: currentTargetLang, assAutoWrap, softFilledIndices: softFilled, emptiedIndices: emptiedSlots,
        };
        const result: SubtitleResult = {
          language: currentTargetLang, sourceName: fileName, sourceText, multiLanguage: multiLanguageMode,
          input, review: { edits: new Map() }, text: assembleSubtitleOutput(input),
          extension: getOutputFileExtension(fileType, needsBilingual, bilingualFormat, sourceExt, assNativeRebuild),
          translatedOnly: exportMode === "both" ? {
            text: assembleSubtitleOutput({ ...input, isBilingual: false }),
            extension: getOutputFileExtension(fileType, false, bilingualFormat, sourceExt),
          } : undefined,
        };
        history.enqueue(result.translatedOnly?.text ?? result.text);
        const previous = uploadMode === "single" || isCarriedFile() ? results[currentTargetLang] : undefined;
        if (isScopedRetry() && previous?.sourceText === sourceText) {
          result.review = previous.review;
          if (previous.review.edits.size) {
            const { edits, conflicts } = mergeSubtitleEdits(
              pureMachineText(previous), pureMachineText(result), fileType, previous.review.edits,
            );
            result.review = { ...previous.review, edits, onlyEdited: previous.review.onlyEdited && edits.size > 0 };
            if (conflicts) message.warning(tTranslation("retryKeptEdits"));
          }
        }
        if (uploadMode === "multiple") {
          await saveBatchFiles(currentTargetLang, buildFiles(result));
        } else {
          setResults((prev) => ({ ...prev, [currentTargetLang]: result }));
          activeLanguage ??= currentTargetLang;
          if (currentTargetLang === activeLanguage) {
            setSelectedLanguage(currentTargetLang);
            setPreferredView("review");
          }
        }

        if (multiLanguageMode && currentTargetLang !== targetLangs[targetLangs.length - 1]) {
          await delay(500);
        }
      } catch (error: unknown) {
        // 双语产物失败时正文换成双语提示;级联中止不算失败(reportLangFailure 返回 false)。
        // 带上 fileName:整语言失败也要进重试的文件维范围,否则那个文件会被判成"没失败"而跳过。
        const detail = needsBilingual ? [describeError(error, tTranslation), tSubtitle("bilingualError")].join(" ") : undefined;
        if (reportLangFailure(error, currentTargetLang, detail, fileName)) hasFailedLang = true;
      }
    }

    if (hasFailedLang) noteFileFailure(fileName);
  };

  const handleCopyResult = () => preview && copyToClipboard(renderResult(preview));
  const handleExportResult = (choice: "preview" | "translatedOnly" | "both" | "all" | "retry") => runExport(async () => {
    if (!preview) return;
    const languages = choice === "all" || choice === "retry" ? availableLanguages : [preview.language];
    const entries = resultFiles(languages, choice === "retry" ? failedIds : undefined);
    if (choice === "both" || choice === "all" || choice === "retry") {
      await saveFiles({
        entries, zip: zipFor(entries.length), warnOnZipSize: true, sourceFileName: preview.sourceName,
        hasFailures: hadRunFailures(), t, tTranslation, message,
      });
      return;
    }
    const file = entries[choice === "translatedOnly" ? 0 : entries.length - 1];
    try {
      const written = await downloadFile(file.content, file.name);
      rememberSaved(file.name, file.content);
      markSaved([file.id]);
      message.success(describeExport(t, written));
    } catch {
      if (fileCount > 1) markFailed(file.id);
      message.error(t("exportFailed", { fileName: file.name }));
    }
  });

  const exportDisabled = exporting || isTranslating || !preview;
  const manyLanguages = availableLanguages.length > 1;
  const fileCount = availableLanguages.reduce((count, lang) => count + (results[lang].translatedOnly ? 2 : 1), 0);
  const exportButton = fileCount > 1 ? (
    <Button
      className={styles.exportButton}
      type="primary"
      size="small"
      icon={<DownloadOutlined aria-hidden />}
      disabled={exportDisabled}
      loading={exporting}
      onClick={() => handleExportResult("all")}>
      {tTranslation("exportAllFile")} <bdi>({fileCount}){zipFor(fileCount) && " · ZIP"}</bdi>
    </Button>
  ) : (
    <Button
      className={styles.exportButton}
      aria-label={preview?.input.isBilingual ? tSubtitle("exportBilingual") + " ." + preview.extension : undefined}
      type="primary"
      size="small"
      icon={<DownloadOutlined aria-hidden />}
      disabled={exportDisabled}
      loading={exporting}
      onClick={() => handleExportResult("preview")}>
      <span>
        {t("exportFile")}
        {preview && <> <bdi dir="ltr">.{preview.extension}</bdi></>}
      </span>
    </Button>
  );

  const onAddToSingle = (file: File) => {
    const languages = availableLanguages.filter((lang) => results[lang].sourceText === sourceText);
    if (!languages.length) {
      clearResults();
      return true;
    }
    const completed = languages.filter((lang) => !results[lang].input.softFilledIndices?.size);
    return continueAsBatch(file, sourceText, completed.map((lang) => ({ lang, entries: buildFiles(results[lang]) })), wasSaved, customFileName);
  };

  const extractInput = useMemo(() => ({ source: sourceText }), [sourceText]);
  const { execute, busy: extracting, cancel: cancelExtraction } = useComputationAction("extractSubtitle", extract, extractInput);
  const handleExtractText = () => {
    if (!sourceText.trim()) {
      message.warning(tSubtitle("noSourceText"));
      return;
    }
    execute((extracted) => {
      if (!extracted) {
        message.error(tSubtitle(extracted === null ? "unsupportedSub" : "noExtractedText"));
        return;
      }
      setExtractedText(extracted);
      setPreferredView("extracted");
      copyToClipboard(extracted, tSubtitle("textExtracted"));
    }, message.error);
  };

  // 作废上一轮翻译产物:Clear All 与换/删上传文件时调用,使译文结果、导出元数据、
  // 失败面板回到"未翻译"初始态。extractedText 是源派生预览,由 prevSourceText
  // 随 sourceText 变化复位,不在此重复。resetProgress 不能漏:翻译按钮下方的
  // TranslationProgressStrip 完成后常驻成 DONE 凭据,只认自己的 ✕(onDismiss) ——
  // 不清进度,Clear All 后它还顶着「翻译完成」。
  const clearResults = () => {
    clearFailed();
    resetProgress();
    resetResults();
    setPreferredView("review");
    clearLiveLines();
    clearFailures();
  };

  const viewOptions: { label: string; value: OutputView }[] = [];
  if (canReview) viewOptions.push({ label: tSubtitle("reviewTitle"), value: "review" });
  if (hasVisibleResult) viewOptions.push({ label: tSubtitle("viewRawSubtitle"), value: "raw" });
  if (extractedText) viewOptions.push({ label: tTranslation("extractedText"), value: "extracted" });

  const hasOutputCard = hasVisibleResult || Boolean(extractedText);

  const singleViewTitle =
    effectiveView === "extracted" ? tTranslation("extractedText") : effectiveView === "review" ? tSubtitle("reviewTitle") : tTranslation("translationResult");

  const setTargetLanguages = (next: string[]) =>
    updateTargetLanguages(next, uploadMode === "multiple" ? multipleFiles : undefined, preview?.sourceText === sourceText);

  const handleStartTranslate = () => {
    cancelExtraction();
    if (!isScopedRetry()) clearFailed();
    return uploadMode === "single"
      ? runTranslation(performTranslation, sourceText)
      : runBatchTranslation(performTranslation, multipleFiles, readFile, tSubtitle("noFileUploaded"), zipPreferred, customFileName);
  };

  const retryTranslation = () => {
    if (uploadMode === "single" && preview && preview.sourceText !== sourceText) return handleStartTranslate();
    return runRetry(handleStartTranslate);
  };


  const optionsId = React.useId();
  const optionsTitle = tSubtitle("subtitleFormat");

  return (
    <div aria-busy={isFileProcessing || undefined}>
      <div className="translation-workspace">
        <div className="translation-workbench">
          <div className="translation-source">
            <UploadSourceCard upload={upload} stats={sourceStats} fileTypes={uploadFileTypes} multiFile textDirection="auto" locked={isTranslating || exporting} onClear={clearResults} onSourceChange={clearResults} onBatchChange={onBatchChange} onAddToSingle={onAddToSingle}>
              {notice}
              {uploadMode === "single" && sourceText.trim() && (
                sourceFileType === "error" ? (
                  <Alert type="warning" showIcon title={tSubtitle("unsupportedSub")} className="!mt-3" />
                ) : sourceInspection ? (
                  <div className={styles.inspectionBar}>
                    <div className={styles.inspectionMeta}>
                      <span className={styles.formatBadge}>{sourceFileType?.toUpperCase()}</span>
                      <span className={styles.metaStat}>{tSubtitle("subtitleCueCount", { count: sourceInspection.cueCount })}</span>
                      {sourceInspection.durationMs !== null && sourceInspection.durationMs > 0 && (
                        <>
                          <span aria-hidden className={styles.metaDot}>·</span>
                          <span dir="ltr" className={`${styles.metaStat} font-mono`}>
                            <ClockCircleOutlined aria-hidden />
                            {formatSubtitleDuration(sourceInspection.durationMs)}
                          </span>
                        </>
                      )}
                    </div>
                    <Button
                      type="text"
                      size="small"
                      disabled={isTranslating}
                      loading={extracting} onClick={handleExtractText}
                      icon={<FormatPainterOutlined aria-hidden />}
                      className={styles.extractBtn}>
                      {tTranslation("extractText")}
                    </Button>
                  </div>
                ) : null
              )}
            </UploadSourceCard>
          </div>

          <Card
            className="translation-panel translation-setup"
            title={
              <h2 className="translation-panel-title">
                <ControlOutlined aria-hidden />
                <span>{t("configuration")}</span>
              </h2>
            }
            extra={
              <Space size={4}>
                <TranslationSettingsExport disabled={isTranslating} onExport={exportSettings} />
                <Tooltip title={tTranslation("importSettingTooltip")}>
                  <Button
                    type="text"
                    icon={<ImportOutlined aria-hidden />}
                    size="small"
                    disabled={isTranslating}
                    onClick={async () => {
                      await importSettings();
                    }}
                    aria-label={tTranslation("importSettingTooltip")}
                  />
                </Tooltip>
              </Space>
            }>
            <Form layout="vertical" className="translation-languages">
              <LanguageSelector
                sourceLanguage={sourceLanguage}
                targetLanguage={targetLanguage}
                targetLanguages={targetLanguages}
                multiLanguageMode={multiLanguageMode}
                handleLanguageChange={handleLanguageChange}
                handleSwapLanguages={handleSwapLanguages}
                setTargetLanguages={setTargetLanguages}
                setMultiLanguageMode={setMultiLanguageMode}
                onOpenBatchMultiLang={() => setMultiLangModalOpen(true)}
                translationMethod={translationMethod}
                translationModel={translationModel}
                disabled={isTranslating}
              />
            </Form>

            <ApiStatusBlock disabled={isTranslating} />

            {LLM_MODELS.includes(translationMethod) && (
              <ContextTranslationBlock
                enabled={contextAware}
                onEnabledChange={setContextAware}
                disabled={isTranslating}
                compact
              />
            )}
          </Card>

          <div className="translation-run">
            {!isRunActiveOrStopped && (
              <div className="translation-action-row">
                <Button
                  type="primary"
                  size="large"
                  icon={<GlobalOutlined aria-hidden />}
                  className="translation-start"
                  disabled={exporting || isFileProcessing || modelPending}
                  onClick={handleStartTranslate}>
                  {multiLanguageMode ? `${tTranslation("translate")} | ${joinLanguageCount(tTranslation("totalLanguages"), targetLanguages.length || 0)}` : tTranslation("translate")}
                </Button>
                <Button
                  href={`#${optionsId}`}
                  icon={<ControlOutlined aria-hidden />}
                  className="translation-options-jump">
                  {optionsTitle}
                </Button>
              </div>
            )}

            <TranslationRunProgress
              tool="subtitle-translator"
              batch={uploadMode === "multiple"}
              languages={targetOptions}
              onResume={retryTranslation}
              onRestart={handleStartTranslate}
              waitingLabel={tSubtitle("liveWaiting")}
              noneSucceededLabel={tSubtitle("liveNoneSucceeded")}
            />
          </div>

          <Card
            id={optionsId}
            tabIndex={-1}
            className="translation-panel translation-options"
            title={
              <h2 className="translation-panel-title">
                <FileTextOutlined aria-hidden />
                <span>{optionsTitle}</span>
              </h2>
            }>
            <div className={styles.outputSection}>

              <div className={styles.controlGroup}>
                <span className={styles.controlLabelRow}>{tSubtitle("outputModeLabel")}</span>
                <Segmented
                  disabled={isTranslating}
                  block
                  size="small"
                  value={exportMode}
                  onChange={(value) => setExportMode(value as "translatedOnly" | "bilingual" | "both")}
                  options={[
                    { label: tSubtitle("translatedOnly"), value: "translatedOnly" },
                    { label: tSubtitle("bilingual"), value: "bilingual" },
                    {
                      label: (
                        <Tooltip title={tSubtitle("bilingualTooltip")}>
                          <div>{tSubtitle("exportBoth")}</div>
                        </Tooltip>
                      ),
                      value: "both",
                    },
                  ]}
                />
              </div>

              {needsBilingual && (
                <div className={styles.controlGroup}>
                  <span className={styles.controlLabelRow}>{tSubtitle("bilingualOrderLabel")}</span>
                  <Segmented
                    disabled={isTranslating}
                    block
                    size="small"
                    value={bilingualOrder}
                    onChange={(value) => setBilingualOrder(value as BilingualOrder)}
                    options={[
                      // i18n key 跟 enum value 同名;UI 文案保留用户视角的"译文在上/下"
                      { label: tSubtitle("translationFirst"), value: "translationFirst" },
                      { label: tSubtitle("originalFirst"), value: "originalFirst" },
                    ]}
                  />
                </div>
              )}

              {showBilingualFormatChoice && (
                <div className={styles.controlGroup}>
                  <span className={styles.controlLabelRow}>
                    <span>{tSubtitle("bilingualFormatLabel")}</span>
                    <Tooltip title={tSubtitle("bilingualFormatTooltip")}>
                      <QuestionCircleOutlined aria-hidden className={styles.helpIcon} />
                    </Tooltip>
                  </span>
                  <Segmented
                    disabled={isTranslating}
                    block
                    size="small"
                    value={bilingualFormat}
                    onChange={(value) => setBilingualFormat(value as BilingualFormat)}
                    options={[
                      { label: "ASS", value: "ass" },
                      { label: "SRT", value: "srt" },
                    ]}
                  />
                </div>
              )}

              {showNativeRebuildChoice && (
                <div className={styles.controlGroup}>
                  <span className={styles.controlLabelRow}>
                    <span>{tSubtitle("assNativeModeLabel")}</span>
                    <Tooltip title={tSubtitle("assNativeModeTooltip")}>
                      <QuestionCircleOutlined aria-hidden className={styles.helpIcon} />
                    </Tooltip>
                  </span>
                  <Segmented
                    disabled={isTranslating}
                    block
                    size="small"
                    value={assNativeRebuild ? "rebuild" : "source"}
                    onChange={(value) => setAssNativeRebuild(value === "rebuild")}
                    options={[
                      { label: tSubtitle("assNativeModeSource"), value: "source" },
                      { label: tSubtitle("assNativeModeRebuild"), value: "rebuild" },
                    ]}
                  />
                </div>
              )}

              {showAssStyle && (
                <Tooltip title={tSubtitle("assStyleTooltip")}>
                  <Button
                    block
                    disabled={isTranslating}
                    onClick={() => setAssStyleOpen(true)}
                    className={styles.assStyleBtn}>
                    <span className={styles.assStyleLabel}>
                      <FormatPainterOutlined aria-hidden />
                      <span>{tSubtitle("assStyleButton")}</span>
                    </span>
                    <span className={styles.assPresetName}>
                      {tSubtitle(`assPreset${safeAssPreset.charAt(0).toUpperCase()}${safeAssPreset.slice(1)}`)}
                    </span>
                  </Button>
                </Tooltip>
              )}

              <TranslationExportOptions className={styles.zipRow} options={options} disabled={isTranslating || exporting} />
            </div>

            <Collapse
              ghost
              size="small"
              className={styles.advancedCollapse}
              activeKey={advancedOpen ? ["advanced"] : []}
              onChange={(keys) => setAdvancedOpen(Array.isArray(keys) ? keys.includes("advanced") : keys === "advanced")}
              items={[
                {
                  key: "advanced",
                  label: (
                    <Space>
                      <ControlOutlined aria-hidden style={{ color: "var(--text-secondary)" }} />
                      <Text strong>{t("advancedSettings")}</Text>
                    </Space>
                  ),
                  children: (
                    <AdvancedTranslationSettings
                      disabled={isTranslating}
                      customFileName={customFileName}
                      lockedBatchTemplate={lockedBatchTemplate}
                      setCustomFileName={setCustomFileName}
                      removeChars={removeChars}
                      setRemoveChars={setRemoveChars}
                      retryCount={retryCount}
                      setRetryCount={setRetryCount}
                      requestTimeoutSec={requestTimeoutSec}
                      setRequestTimeoutSec={setRequestTimeoutSec}
                      useCache={useCache}
                      setUseCache={setUseCache}
                      singleFileMode={singleFileMode}
                      setSingleFileMode={setSingleFileMode}
                    />
                  ),
                },
              ]}
            />
          </Card>
        </div>

        {/* Partial-failure panel: auto-retried once, still-failed lines kept originals */}
        <TranslateFailurePanel
          count={failedCount}
          lines={failedLines}
          failedLangs={failedLangs}
          reason={failedReason}
          disabled={isTranslating || exporting}
          onRetry={retryTranslation}
        />

        {/* Unified Bottom Output Workbench */}
        {uploadMode === "single" && hasOutputCard && (
          <section className={styles.outputCard} ref={resultRef}>
            <div className={styles.outputHeader}>
              <div className={styles.outputTitleGroup}>
                <span aria-hidden className={styles.accentDot} />
                {viewOptions.length > 1 ? (
                  <Segmented
                    size="small"
                    value={effectiveView}
                    onChange={(v) => setPreferredView(v as OutputView)}
                    options={viewOptions}
                  />
                ) : (
                  <span className={styles.outputTitle}>{singleViewTitle}</span>
                )}
                {effectiveView !== "extracted" && preview && !manyLanguages && multiLanguageMode && (
                  <Tag style={{ margin: 0 }}>{languageLabel(preview.language)}</Tag>
                )}
                {canReview && preview && preview.review.edits.size > 0 && effectiveView !== "extracted" && (
                  <Tag color="processing" style={{ margin: 0 }}>
                    {tSubtitle("reviewEditedCount", { count: preview.review.edits.size })}
                  </Tag>
                )}
              </div>

              <div className={styles.outputActions}>
                {effectiveView === "extracted" ? (
                  <Button type="text" size="small" icon={<CopyOutlined aria-hidden />} onClick={() => copyToClipboard(extractedText)}>
                    {t("copy")}
                  </Button>
                ) : (
                  <>
                    <Button type="text" size="small" icon={<CopyOutlined aria-hidden />} onClick={handleCopyResult}>
                      {t("copy")}
                    </Button>
                    {preview && failedIds.length > 0 && (
                      <RetryFailedExports disabled={exportDisabled} onRetry={() => handleExportResult("retry")} />
                    )}
                    {preview && (manyLanguages || preview.translatedOnly) ? (
                      <Space.Compact size="small" className={styles.exportGroup}>
                        {exportButton}
                        <Dropdown
                          trigger={["click"]}
                          disabled={exportDisabled}
                          autoFocus
                          menu={{
                            items: [
                              {
                                key: "current",
                                label: <>{preview.translatedOnly ? tSubtitle("exportBilingual") : tTranslation("exportCurrentLanguage")} <bdi dir="ltr">.{preview.extension}</bdi></>,
                                onClick: () => handleExportResult("preview"),
                              },
                              preview.translatedOnly ? {
                                key: "translatedOnly",
                                label: <>{tSubtitle("exportTranslatedOnly")} <bdi dir="ltr">.{preview.translatedOnly.extension}</bdi></>,
                                onClick: () => handleExportResult("translatedOnly"),
                              } : null,
                              manyLanguages && preview.translatedOnly ? {
                                key: "both",
                                label: <>{tTranslation("exportCurrentLanguage")} (2){zipFor(2) && " · ZIP"}</>,
                                onClick: () => handleExportResult("both"),
                              } : null,
                            ],
                          }}>
                          <Button
                            type="primary"
                            disabled={exportDisabled}
                            aria-label={tTranslation("exportOptions")}
                            aria-haspopup="menu"
                            title={tTranslation("exportOptions")}
                            icon={<DownOutlined aria-hidden />}
                          />
                        </Dropdown>
                      </Space.Compact>
                    ) : exportButton}
                  </>
                )}
              </div>
            </div>

            {effectiveView !== "extracted" && manyLanguages && (
              <div className={styles.langTabStrip} role="group" aria-label={tTranslation("targetLanguage")}>
                {availableLanguages.map((lang) => {
                  const active = lang === selectedLanguage;
                  const count = results[lang].review.edits.size;
                  return (
                    <button
                      type="button"
                      key={lang}
                      className={`${styles.langTab} ${active ? styles.langTabActive : ""}`}
                      aria-pressed={active}
                      disabled={isTranslating}
                      onClick={() => setSelectedLanguage(lang)}>
                      <span>{languageLabel(lang)}</span>
                      {count > 0 && <span aria-label={tSubtitle("reviewEditedCount", { count })}>•</span>}
                    </button>
                  );
                })}
              </div>
            )}

            <div className={styles.outputBody}>
              {canReview && preview && (
                <div style={{ display: effectiveView === "review" ? undefined : "none" }}>
                  <BilingualReviewPanel
                    key={preview.language}
                    embedded
                    sourceText={preview.sourceText}
                    sourceFormat={preview.input.fileType}
                    translatedText={reviewText}
                    translatedFormat={preview.input.fileType}
                    review={preview.review}
                    onReviewChange={(review) => setResults((prev) => ({
                      ...prev, [preview.language]: { ...preview, review },
                    }))}
                  />
                </div>
              )}

              {effectiveView === "raw" && hasVisibleResult && (
                <>
                  <TextArea
                    value={resultStats.isTooLong ? resultStats.displayText : effectiveTranslatedText}
                    dir="auto"
                    rows={10}
                    readOnly
                    aria-label={tTranslation("translationResult")}
                    className={styles.rawTextarea}
                  />
                  <StatsFooter charCount={resultStats.charCount} lineCount={resultStats.lineCount} isReadOnly={resultStats.isTooLong} />
                </>
              )}

              {effectiveView === "extracted" && extractedText && (
                <>
                  <TextArea
                    value={extractedStats.displayText}
                    dir="auto"
                    rows={10}
                    readOnly
                    aria-label={tTranslation("extractedText")}
                    className={styles.rawTextarea}
                  />
                  <StatsFooter charCount={extractedStats.charCount} lineCount={extractedStats.lineCount} isReadOnly={extractedStats.isTooLong} />
                </>
              )}
            </div>
          </section>
        )}
      </div>

      {multiLangModalOpen && (
        <MultiLanguageSettingsModal
          open={multiLangModalOpen}
          onClose={() => setMultiLangModalOpen(false)}
          targetLanguages={targetLanguages}
          setTargetLanguages={setTargetLanguages}
          setMultiLanguageMode={setMultiLanguageMode}
          sourceLanguage={sourceLanguage}
          translationMethod={translationMethod}
          translationModel={translationModel}
        />
      )}

      {assStyleOpen && (
        <AssStyleDrawer
          open={assStyleOpen}
          onClose={() => setAssStyleOpen(false)}
          config={assStyle}
          preset={safeAssPreset}
          customStyle={assCustomStyle}
          onChange={handleAssChange}
          isOriginalFirst={isOriginalFirst}
          sourceLang={sourceLanguage}
          targetLang={targetLanguage}
          sourceSample={assPreviewSourceSample}
          autoWrap={assAutoWrap}
          onAutoWrapChange={setAssAutoWrap}
        />
      )}
    </div>
  );
};

export default SubtitleTranslator;
