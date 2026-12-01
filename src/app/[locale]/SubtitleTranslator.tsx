"use client";

import React, { useDeferredValue, useState, useMemo } from "react";
import { Card, Button, Typography, Form, Space, App, Tooltip, Segmented, Spin, Collapse, Alert, Switch, Tag, Input, theme } from "antd";
import {
  FileTextOutlined,
  FormatPainterOutlined,
  GlobalOutlined,
  ImportOutlined,
  ControlOutlined,
  ClockCircleOutlined,
  CheckCircleFilled,
  CopyOutlined,
  DownloadOutlined,
  QuestionCircleOutlined,
} from "@ant-design/icons";
import TranslationSettingsExport from "@/app/components/TranslationSettingsExport";
import { useTranslations } from "next-intl";
import { useCopyToClipboard } from "@/app/hooks/useCopyToClipboard";
import useFileUpload from "@/app/hooks/useFileUpload";
import { useResetOnSourceChange } from "@/app/hooks/useResetOnSourceChange";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { useTextStats } from "@/app/hooks/useTextStats";
import { useExportFilename } from "@/app/hooks/useExportFilename";
import { useRevealResult } from "@/app/hooks/useRevealResult";
import { buildReviewPairs, formatSubtitleDuration, inspectSubtitleSource } from "./subtitleCues";
import { deriveBilingualControlsVisibility, type DetectedSubtitleFormat } from "./bilingualControls";

import { splitTextIntoLines, downloadFile, applyRemoveCharsToLines, describeError, describeExport, getFileTypePresetConfig, joinLanguageCount } from "@/app/utils";
import {
  detectSubtitleFormat,
  normalizeSrtVariantTimecodes,
  getOutputFileExtension,
  filterSubLines,
  ASS_STYLE_PRESETS,
  prepareAssForTranslation,
  restoreAssAfterTranslation,
  applyRemoveCharsToAssLines,
  appendBilingualSuffix,
  assembleSubtitleOutput,
  SUBTITLE_DEFAULTS,
  type BilingualFormat,
  type AssStyleConfig,
  type AssStylePreset,
} from "@/app/lib/translation/formats/subtitle";
import { LLM_MODELS } from "@/app/lib/translation";
import { transformSkippingSoftFilled, collectEmptiedSlots } from "@/app/lib/translation/softFill";
import { delay } from "@/app/lib/translation/retry";
import LanguageSelector from "@/app/components/LanguageSelector";
import { useLanguageOptions } from "@/app/components/languages";
import ApiStatusBlock from "@/app/components/ApiStatusBlock";
import ContextTranslationBlock from "@/app/components/ContextTranslationBlock";
import TranslationProgressStrip from "@/app/components/TranslationProgressStrip";
import { createTranslationHistoryRecorder } from "@/app/lib/storage/translationHistory";
import { useTranslationContext } from "@/app/components/TranslationContext";
import StatsFooter from "@/app/components/StatsFooter";
import ToggleRow from "@/app/components/styled/ToggleRow";
import AdvancedTranslationSettings from "@/app/components/AdvancedTranslationSettings";
import { estimateZipBytes, finalizeBatchZip, ZIP_MAX_ESTIMATED_BYTES, type ZipEntry } from "@/app/hooks/translation/batchZip";
import TranslateFailurePanel from "@/app/components/TranslateFailurePanel";

import UploadSourceCard from "@/app/components/UploadSourceCard";
import styles from "./subtitleTranslator.module.css";

import dynamic from "next/dynamic";
import { useFileExport } from "@/app/hooks/useFileExport";
import { useLockExportFolder } from "@/app/components/ExportFolder";
const AssStyleDrawer = dynamic(() => import("./AssStyleDrawer"), { ssr: false });
// Deferred panels: only mounted behind interaction gates (isTranslating /
// review-conditions / multiLangModalOpen), so their chunks stay off first load.
const LiveTranslationResults = dynamic(() => import("./LiveTranslationResults"), { ssr: false });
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
    translateBatch,
    runTranslation,
    sourceLanguage,
    targetLanguage,
    targetLanguages,
    setTargetLanguages,
    useCache,
    setUseCache,
    removeChars,
    setRemoveChars,
    multiLanguageMode,
    setMultiLanguageMode,
    translatedText,
    setTranslatedText,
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
    isDisposed,
    isTranslating,
    resetProgress,
    liveLinesStore,
    clearLiveLines,
    recordLiveLine,
    progressPercent,
    progressInfo,
    runContext,
    batchSummary,
    handleLanguageChange,
    handleSwapLanguages,
    requestCancel,
    isCancelRequested,
    runCancelled,
    retryCount,
    setRetryCount,
    requestTimeoutSec,
    setRequestTimeoutSec,
    runBatchTranslation,
    reportLangFailure,
    noteFileFailure,
    recordBatchTarget,
  } = useTranslationContext();

  useLockExportFolder(isTranslating);
  const { targetOptions } = useLanguageOptions();
  const { message } = App.useApp();
  const exportFile = useFileExport();
  const { token } = theme.useToken();

  const sourceStats = useTextStats(sourceText);
  const [reviewDraft, setReviewDraft] = useState<{ text: string; editedCount: number } | null>(null);
  const effectiveTranslatedText = reviewDraft?.text ?? translatedText;
  const resultStats = useTextStats(effectiveTranslatedText);

  // 多语言 >1 时【下载调用成功】的语种（浏览器是否真正落盘不可观测；异常会走
  // catch，不会记录）。不能用 failedLangs 反推：runTranslation 在 validate 之前
  // 就 clearFailures()，重试卡在校验时会把上一轮的失败语种“洗白”，于是页面会
  // 宣称全部导出、而那个语言的稿子从没写出来。
  const [exportedLangs, setExportedLangs] = useState<string[]>([]);
  const [seenSourceLanguage, setSeenSourceLanguage] = useState(sourceLanguage);
  if (seenSourceLanguage !== sourceLanguage) {
    setSeenSourceLanguage(sourceLanguage);
    setExportedLangs([]);
  }
  const hasVisibleResult = Boolean(translatedText && !(multiLanguageMode && targetLanguages.length > 1));
  // 多语言 >1 时不显示单语结果卡（避免把一种语言冒充全部），但产物已自动下载。
  // 没有这行汇总，页面上只剩「对照校对 - 某一种语言」，用户不知道另一种去了哪。
  // 只列下载成功的语种；预览语言失败时 translatedText 为空，但汇总仍要出现。
  // 与当前目标集求交集：移除一个语种后，它的旧文件不该继续出现在汇总里。
  const exportedSummaryLangs = multiLanguageMode && targetLanguages.length > 1 ? targetLanguages.filter((code) => exportedLangs.includes(code)) : [];
  const showExportedSummary = Boolean(!isTranslating && !isCancelRequested() && exportedSummaryLangs.length > 0);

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
  const deferredSourceText = useDeferredValue(sourceText);

  // 单文件文本格式检测（供预览标牌、结构检查、提取纯文本与单文件模式控制显隐使用）。
  const sourceFileType = useMemo<DetectedSubtitleFormat | null>(
    () => (deferredSourceText.trim() ? detectSubtitleFormat(splitTextIntoLines(deferredSourceText)) : null),
    [deferredSourceText],
  );
  const batchFileNames = useMemo(() => multipleFiles.map((f) => f.name), [multipleFiles]);

  const sourceInspection = useMemo(
    () => (uploadMode === "single" && deferredSourceText.trim() && sourceFileType && sourceFileType !== "error" ? inspectSubtitleSource(deferredSourceText, sourceFileType) : null),
    [uploadMode, deferredSourceText, sourceFileType],
  );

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
  // 默认关：媒体服务器（Plex/Jellyfin/MKVToolNix）要的是散装文件，自动打包会
  // 直接破坏那条用法；ZIP 是给「一跑上百个语种、浏览器会拦连续下载」的场景用的。
  const [zipMultiLanguage, setZipMultiLanguage] = useLocalStorage<boolean>("subtitle-translator-zipMultiLanguage", false);
  const [advancedOpen, setAdvancedOpen] = useLocalStorage<boolean>("subtitle-translator-advancedOpen", false);
  const [multiLangModalOpen, setMultiLangModalOpen] = useState(false);
  const [assStyleOpen, setAssStyleOpen] = useState(false);
  // 提取出的纯文本预览 — 只在 SubtitleTranslator 和 MDTranslator 用,
  // 不应该污染 TranslationProvider 的共享 state。
  const [extractedText, setExtractedText] = useState("");
  const [preview, setPreview] = useState<{
    extension: string;
    language: string;
    bilingual: boolean;
    bilingualSuffix: boolean;
    sourceText: string;
    sourceFormat: string;
  } | null>(null);
  const translatedTextLang = preview?.language;
  const reviewLangCode = translatedTextLang ?? targetLanguages[0] ?? targetLanguage;
  const reviewLanguageLabel = multiLanguageMode && targetLanguages.length > 1 ? targetOptions.find((option) => option.value === reviewLangCode)?.label : undefined;
  const { customFileName, setCustomFileName, generateFileName } = useExportFilename("subtitle-translator");

  const canReviewBase = Boolean(
    uploadMode === "single" &&
      translatedText &&
      preview &&
      sourceText === preview.sourceText &&
      exportMode === "translatedOnly" &&
      !preview.bilingual &&
      failedCount === 0 &&
      !isTranslating,
  );
  const reviewPairCount = useMemo(
    () => (canReviewBase && preview ? buildReviewPairs(preview.sourceText, preview.sourceFormat, translatedText, preview.extension).length : 0),
    [canReviewBase, preview, translatedText],
  );
  const canReview = canReviewBase && reviewPairCount > 0;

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
  const resultRef = useRevealResult(isTranslating, (hasVisibleResult || canReview || showExportedSummary) && !(failedCount > 0 || failedLangs.length > 0 || runHadFailures) && !isCancelRequested());

  // 源文一变，上一轮的「已导出」就不再属于当前内容（哪怕只是粘贴了新台词）；
  // 汇总必须跟着消失，否则它会在新源文上宣称旧文件已导出。
  useResetOnSourceChange(sourceText, () => {
    setExtractedText("");
    setExportedLangs([]);
  });

  const recordExportedLang = (lang: string) => {
    // 汇总只覆盖单文件多语言；批量路径的「哪些文件成功了」由现有失败面板/汇总负责。
    if (multipleFiles.length > 1) return;
    setExportedLangs((prev) => (prev.includes(lang) ? prev : [...prev, lang]));
  };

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
    const { contentLines, contentIndices, assContentStartIndex } = filterSubLines(lines, fileType);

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

    // ZIP 是可选项，不能替掉逐文件导出：媒体服务器（Plex/Jellyfin/MKVToolNix）
    // 要的是散装文件。这里在发请求前按体积决定本轮落盘方式 —— 跑完十分钟才发现
    // 装不下，缓存也救不回那段等待。
    const zipWanted = zipMultiLanguage && multiLanguageMode && targetLangs.length > 1;
    const zipProfile = exportMode === "both" ? "subtitle-both" : exportMode === "bilingual" ? "subtitle-bilingual" : "subtitle-translatedOnly";
    const estimatedZipBytes = zipWanted ? estimateZipBytes(sourceText, targetLangs.length, zipProfile) : 0;
    const zipActive = zipWanted && estimatedZipBytes <= ZIP_MAX_ESTIMATED_BYTES;
    const zipEntries: ZipEntry[] = [];
    // 收进 ZIP 的语种:记账等 ZIP 真的落盘后再补（见下方 finalizeBatchZip）。
    const zipLangs: string[] = [];
    if (zipWanted && !zipActive) {
      message.warning(
        tTranslation("zipTooLarge", {
          size: Math.ceil(estimatedZipBytes / (1024 * 1024)),
          limit: Math.ceil(ZIP_MAX_ESTIMATED_BYTES / (1024 * 1024)),
        }),
        10,
      );
    }

    // 预览语言:常规跑 = 本轮第一个语言(旧行为);多语言 scoped 重试 = 保持
    // 当前预览的语言 —— 仅当它也在重试范围内时刷新,否则不动预览。不加这条,
    // 重试会把用户正在校对的 targetLangs[0](现在是第一个【失败】语言)静默
    // 换掉;重试再失败时预览也不会被清空(runTranslation 在 scoped 重试下不清
    // translatedText)。单语言模式恒取 targetLangs[0]:预览是唯一输出。
    const previewLang = multiLanguageMode && isScopedRetry() && translatedTextLang ? (targetLangs.includes(translatedTextLang) ? translatedTextLang : null) : targetLangs[0];

    const fileName = fileNameSet || multipleFiles[0]?.name || "subtitle";
    const captureHistory = createTranslationHistoryRecorder("subtitle", sourceText);
    // 源文件物理扩展名:SSA 与 ASS 共用 "ass" 管线,导出时靠它回写 .ssa
    const dotIdx = fileName.lastIndexOf(".");
    const sourceExt = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : undefined;

    // Helper to generate subtitle output based on bilingual mode — assembly
    // itself lives in formats/subtitle assembleSubtitleOutput (shared with the CLI).
    // softFilledIndices:双语装配据此判断哪些行只出一半 —— 必须是【引擎给的
    // 软失败下标】而不是"译文==原文"的字符串比较,否则专有名词/数字/♪ 这类
    // 合法译成自身的行会被吃掉一半(见 formats/subtitle 的 isSoftFilledHalf)。
    const generateSubtitle = (isBilingual: boolean, translatedLines: string[], exportLang: string, softFilledIndices?: ReadonlySet<number>, emptiedIndices?: ReadonlySet<number>): string =>
      assembleSubtitleOutput({ lines, contentIndices, contentLines, translatedLines, fileType, assContentStartIndex, tagMaps, isBilingual, isOriginalFirst, bilingualFormat, assNativeRebuild, assStyle, sourceLanguage, exportLang, assAutoWrap, softFilledIndices, emptiedIndices });

    // ASS 标签保护：翻译前剥离覆盖标签和 \N，翻译后还原
    const isAss = fileType === "ass";
    const { cleanLines, tagMaps } = isAss ? prepareAssForTranslation(contentLines) : { cleanLines: contentLines, tagMaps: [] };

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
          // ⚠ ASS 必须在这里还原成人能读的形态(prepareAssForTranslation 换成了 ###n###)。
          onLineTranslated: enableLiveStream
            ? (result) => {
                recordLiveLine(
                  isAss
                    ? {
                        ...result,
                        original: contentLines[result.index] ?? result.original,
                        translation: restoreAssAfterTranslation([result.translation], [tagMaps[result.index]])[0],
                      }
                    : result,
                );
              }
            : undefined,
        });
        // removeChars 只清理【原始译文】,且必须在 ASS 标签/verbatim 还原【之前】
        // 应用 —— restore 之后应用会损坏 \N 硬换行、{\anX} 标签和绘图坐标行。
        // ASS 用 token 感知版(跳过 ###n### 保护槽),其余格式用通用版;
        // 实现与 CLI 共用同一份(formats/subtitle + textUtils)。
        const cleanedTranslated = transformSkippingSoftFilled(rawTranslatedLines, softFilled, (ls) => (isAss ? applyRemoveCharsToAssLines(ls, removeChars) : applyRemoveCharsToLines(ls, removeChars)));
        // 被 removeChars 有意清空的槽位(整行 ♪ 被删光):装配不能回退原文,
        // 否则用户要求删除的字符原样回来(报过的「移除字符不生效」)。判据与 CLI
        // 共用 collectEmptiedSlots;比较发生在 ASS restore 之前(两份数组同形)。
        const emptiedSlots = collectEmptiedSlots(rawTranslatedLines, cleanedTranslated, softFilled);
        const translatedLines = isAss ? restoreAssAfterTranslation(cleanedTranslated, tagMaps) : cleanedTranslated;

        // Generate file name base
        const langLabel = currentTargetLang;

        // Handle different export modes
        if (exportMode === "both") {
          // Generate and download both translated-only and bilingual versions
          const translatedOnlySubtitle = generateSubtitle(false, translatedLines, currentTargetLang, softFilled, emptiedSlots);
          const bilingualSubtitle = generateSubtitle(true, translatedLines, currentTargetLang, softFilled, emptiedSlots);
          history.enqueue(translatedOnlySubtitle);
          const translatedOnlyExt = getOutputFileExtension(fileType, false, bilingualFormat, sourceExt);
          // 原生 ASS 重新排版产出 v4.00+,即使源是 .ssa 也回写 .ass(仅双语版被重排)。
          const bilingualExt = fileType === "ass" && assNativeRebuild ? "ass" : getOutputFileExtension(fileType, true, bilingualFormat, sourceExt);

          const translatedOnlyFileName = generateFileName(fileName, langLabel, translatedOnlyExt, multiLanguageMode);
          // bilingual 文件在扩展名前插 .bilingual 后缀,避免跟 translatedOnly 文件同名冲突
          // (ASS/LRC 源、SRT+format=srt 三种场景下两个 ext 相同,不区分会被浏览器覆盖下载)
          const bilingualFileName = appendBilingualSuffix(generateFileName(fileName, langLabel, bilingualExt, multiLanguageMode));

          if (zipActive) {
            zipEntries.push({ name: translatedOnlyFileName, content: translatedOnlySubtitle }, { name: bilingualFileName, content: bilingualSubtitle });
            // ZIP 路径的记账推迟到【落盘成功】之后（见下方 finalizeBatchZip）——
            // 打包失败时若现在就记，「已导出：xx、yy」会与「ZIP 打包失败」同屏对冲。
            zipLangs.push(currentTargetLang);
          } else {
            // 记下实际写入名:导出目录下重跑会让路成 `x (1).srt`,toast 必须照实报
            const writtenOnly = await downloadFile(translatedOnlySubtitle, translatedOnlyFileName);
            const writtenBilingual = await downloadFile(bilingualSubtitle, bilingualFileName);

            // Show success message for single file mode — 行级软失败时降级,
            // 不跟失败面板唱反调
            if (!multiLanguageMode && multipleFiles.length <= 1 && !hadRunFailures()) {
              // 两个文件同一目录,合成一条:报的是实际写入名(可能带让路后缀)
              message.success(describeExport(t, { fileName: `${writtenOnly.fileName}, ${writtenBilingual.fileName}`, dir: writtenOnly.dir }));
            }
            recordExportedLang(currentTargetLang);
            recordBatchTarget(currentTargetLang);
          }

          // 多语言模式下只把 previewLang(常规跑 = 第一个语言)写入 translatedText
          // 作 UI 预览;其它语言已落盘(或收进 zipEntries),UI 不再重复展示
          if (currentTargetLang === previewLang) {
            setTranslatedText(bilingualSubtitle);
            setPreview({ extension: bilingualExt, language: currentTargetLang, bilingual: true, bilingualSuffix: true, sourceText, sourceFormat: fileType });
            setPreferredView("review");
            setReviewDraft(null);
          }
        } else {
          // Generate single version based on mode
          const finalSubtitle = generateSubtitle(needsBilingual, translatedLines, currentTargetLang, softFilled, emptiedSlots);
          history.enqueue(finalSubtitle);
          // 原生 ASS 重新排版(双语)产出 v4.00+ → .ass,即使源是 .ssa。
          const fileExt = fileType === "ass" && needsBilingual && assNativeRebuild ? "ass" : getOutputFileExtension(fileType, needsBilingual, bilingualFormat, sourceExt);
          const downloadFileName = generateFileName(fileName, langLabel, fileExt, multiLanguageMode);

          // Always download in multi-language mode
          if (multiLanguageMode || multipleFiles.length > 1) {
            if (zipActive) {
              zipEntries.push({ name: downloadFileName, content: finalSubtitle });
              zipLangs.push(currentTargetLang);
            } else {
              await downloadFile(finalSubtitle, downloadFileName);
              recordExportedLang(currentTargetLang);
              recordBatchTarget(currentTargetLang);
            }
          }

          if (currentTargetLang === previewLang) {
            setTranslatedText(finalSubtitle);
            setPreview({ extension: fileExt, language: currentTargetLang, bilingual: needsBilingual, bilingualSuffix: false, sourceText, sourceFormat: fileType });
            setPreferredView("review");
            setReviewDraft(null);
          }
        }

        if (multiLanguageMode && currentTargetLang !== targetLangs[targetLangs.length - 1]) {
          await delay(500);
        }
      } catch (error: unknown) {
        // 双语产物失败时正文换成双语提示;级联中止不算失败(reportLangFailure 返回 false)。
        // 带上 fileName:整语言失败也要进重试的文件维范围,否则那个文件会被判成"没失败"而跳过。
        if (reportLangFailure(error, currentTargetLang, needsBilingual ? `${describeError(error, tTranslation)} ${tSubtitle("bilingualError")}` : undefined, fileName)) hasFailedLang = true;
      }
    }

    if (zipActive && zipEntries.length > 0 && !isDisposed()) {
      // 取消/有失败时仍把已完成部分导出（逐文件模式也是这个行为），但不用绿色
      // 成功跟失败面板对冲。
      const zipWritten = await finalizeBatchZip({
        entries: zipEntries,
        sourceFileName: fileName,
        isRetry: isScopedRetry(),
        hasFailures: isCancelRequested() || hasFailedLang || hadRunFailures(),
        t,
        tTranslation,
        message,
      });
      if (!zipWritten) {
        noteFileFailure(fileName, zipLangs);
        return;
      }
      // 记账放在【落盘成功】之后：打包失败时「已导出：xx、yy」不该与
      // 「ZIP 打包失败」同屏出现（界面声称的状态必须与真实状态一致）。
      zipLangs.forEach((lang) => {
        recordExportedLang(lang);
        recordBatchTarget(lang);
      });
    }
    if (hasFailedLang) noteFileFailure(fileName);

    // Show success message after all languages completed (for single file multi-language mode);
    // 有任何 lang 失败时跳过此消息(per-lang error toast 已显示,避免红+绿对冲)
    // isDisposed:中途导航离开时每个 lang 都按级联静默 continue,hasFailedLang
    // 仍是 false —— 不挡会在用户切去的页面上弹"已导出 N 个文件"的假成功。
    // 不设 length > 1 门槛:多语言模式必自动下载(哪怕只剩 1 个语言 —— 单语言
    // scoped 重试就是这个形态),没有 toast 的话用户只看到面板消失 + 一次静默
    // 下载,会误判重试没生效。
    // 行级软失败也要挡住绿色成功：失败面板同屏说着「N 行没译出」，顶部再报
    // 「翻译完成」就是对冲。both 分支早已用 !hadRunFailures()，这里此前只挡了
    // 语言级失败。
    if (!zipActive && multiLanguageMode && multipleFiles.length <= 1 && !hasFailedLang && !hadRunFailures() && !isDisposed() && !isCancelRequested()) {
      const fileCount = exportMode === "both" ? targetLangs.length * 2 : targetLangs.length;
      // 计数不能直接拼在「已导出」前面：zh 会读成「2 已导出」。用语言无关的
      // ×N 后缀说明多份产物；只有 1 份时不显示（那时括号里的数字没有信息量）。
      message.success(fileCount > 1 ? `${tTranslation("translationExported")} × ${fileCount}` : tTranslation("translationExported"));
    }
  };

  const handleExportFile = (contentOverride?: string, successToast?: string) => {
    const uploadFileName = multipleFiles[0]?.name || "subtitle";
    // 输出卡片只在 translatedText 非空时渲染,而 translatedText 写入必伴随 ext/lang
    // 的同帧 setState,所以 handleExportFile 触发时两者必非 null —— ?? 仅作类型收窄兜底
    const fileExt = preview?.extension ?? "srt";
    const langLabel = translatedTextLang ?? targetLanguage;

    // Use custom filename if set, otherwise use default pattern
    let fileName = generateFileName(uploadFileName, langLabel, fileExt, multiLanguageMode);
    // both 模式下的 bilingual 预览要加 .bilingual 后缀,跟翻译时下载的 bilingual 文件名一致
    if (preview?.bilingualSuffix) {
      fileName = appendBilingualSuffix(fileName);
    }
    void exportFile(contentOverride ?? translatedText, fileName, undefined, successToast);
  };

  const handleCopyResult = () => {
    copyToClipboard(effectiveTranslatedText);
  };

  const handleExportResult = () => {
    if (reviewDraft) {
      const committed = reviewDraft.text;
      setTranslatedText(committed);
      setReviewDraft(null);
      handleExportFile(committed, tSubtitle("reviewDownloaded"));
      return;
    }
    handleExportFile();
  };

  const handleExtractText = () => {
    if (!sourceText.trim()) {
      message.warning(tSubtitle("noSourceText"));
      return;
    }
    const liveLines = splitTextIntoLines(sourceText);
    const liveFileType = detectSubtitleFormat(liveLines);
    if (!liveFileType || liveFileType === "error") {
      message.error(tSubtitle("unsupportedSub"));
      return;
    }
    // 裸秒 SRT 变体先归一时间码,否则 filterSubLines 找不到任何 cue 边界、预览为空
    const extractLines = normalizeSrtVariantTimecodes(liveLines, liveFileType);
    const { contentLines } = filterSubLines(extractLines, liveFileType);
    const extracted = contentLines.join("\n").trim();

    if (!extracted) {
      message.error(tSubtitle("noExtractedText"));
      return;
    }

    setExtractedText(extracted);
    setPreferredView("extracted");
    copyToClipboard(extracted, tSubtitle("textExtracted"));
  };

  // 作废上一轮翻译产物:Clear All 与换/删上传文件时调用,使译文结果、导出元数据、
  // 失败面板回到"未翻译"初始态。extractedText 是源派生预览,由 prevSourceText
  // 随 sourceText 变化复位,不在此重复。resetProgress 不能漏:翻译按钮下方的
  // TranslationProgressStrip 完成后常驻成 DONE 凭据,只认自己的 ✕(onDismiss) ——
  // 不清进度,Clear All 后它还顶着「翻译完成」。
  const clearResults = () => {
    resetProgress();
    setTranslatedText("");
    setPreview(null);
    setReviewDraft(null);
    setPreferredView("review");
    setExportedLangs([]);
    clearLiveLines();
    clearFailures();
  };

  const viewOptions: { label: string; value: OutputView }[] = [];
  if (canReview) viewOptions.push({ label: tSubtitle("reviewTitle"), value: "review" });
  if (hasVisibleResult) viewOptions.push({ label: tSubtitle("viewRawSubtitle"), value: "raw" });
  if (extractedText) viewOptions.push({ label: tTranslation("extractedText"), value: "extracted" });

  const hasOutputCard = hasVisibleResult || canReview || Boolean(extractedText);

  const singleViewTitle =
    effectiveView === "extracted" ? tTranslation("extractedText") : effectiveView === "review" ? tSubtitle("reviewTitle") : tTranslation("translationResult");

  const handleStartTranslate = () => {
    setExportedLangs([]);
    return uploadMode === "single" ? runTranslation(performTranslation, sourceText) : runBatchTranslation(performTranslation, multipleFiles, readFile, tSubtitle("noFileUploaded"));
  };

  const currentLangLabel =
    runContext.targetLang && (multiLanguageMode && targetLanguages.length > 1 || (runContext.targetCount ?? 0) > 1)
      ? (targetOptions.find((option) => option.value === runContext.targetLang)?.label ?? runContext.targetLang)
      : undefined;

  const isRunActiveOrStopped = isTranslating || runCancelled || (progressPercent > 0 && progressPercent < 100);

  return (
    <Spin spinning={isFileProcessing} description={t("pleaseWait")} size="large">
      <div className={styles.workspace}>
        <div className={styles.workbenchGrid}>
          {/* Left Column: Upload, Inspection Strip, Primary Action & Live Stream */}
          <div className={styles.paneCol}>
            <UploadSourceCard upload={upload} stats={sourceStats} fileTypes={uploadFileTypes} multiFile textDirection="auto" locked={isTranslating} onClear={clearResults} onSourceChange={clearResults}>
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
                      onClick={handleExtractText}
                      icon={<FormatPainterOutlined aria-hidden />}
                      className={styles.extractBtn}>
                      {tTranslation("extractText")}
                    </Button>
                  </div>
                ) : null
              )}
            </UploadSourceCard>

            {!isRunActiveOrStopped && (
              <div className={styles.actionFooter}>
                <Button
                  type="primary"
                  size="large"
                  block
                  icon={<GlobalOutlined aria-hidden />}
                  className={styles.translateBtn}
                  onClick={handleStartTranslate}>
                  {multiLanguageMode ? `${tTranslation("translate")} | ${joinLanguageCount(tTranslation("totalLanguages"), targetLanguages.length || 0)}` : tTranslation("translate")}
                </Button>
              </div>
            )}

            <TranslationProgressStrip
              cancelled={runCancelled}
              isTranslating={isTranslating}
              percent={progressPercent}
              onCancel={requestCancel}
              onResume={handleStartTranslate}
              resumable={useCache}
              onDismiss={resetProgress}
              multiLanguageMode={multiLanguageMode}
              targetLanguageCount={targetLanguages.length}
              failed={failedCount > 0 || failedLangs.length > 0 || runHadFailures}
              lineFailures={failedCount > 0}
              currentCount={progressInfo.current}
              totalCount={progressInfo.total}
              runContext={runContext}
              currentLangLabel={currentLangLabel}
              batchSummary={uploadMode === "multiple" ? batchSummary : null}>
              {isTranslating && uploadMode === "single" && <LiveTranslationResults embedded store={liveLinesStore} processedCount={progressInfo.current} />}
            </TranslationProgressStrip>
          </div>

          {/* Right Column: Slimmed Craft Studio Configuration */}
          <div className={styles.paneCol}>
            <Card
              title={t("configuration")}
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
              <Form layout="vertical" className="w-full !mb-3">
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

              <div className={styles.outputSection}>
                <div className={styles.sectionHeading}>
                  <FileTextOutlined aria-hidden />
                  <span>{tSubtitle("subtitleFormat")}</span>
                </div>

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
                      icon={<FormatPainterOutlined aria-hidden />}
                      disabled={isTranslating}
                      onClick={() => setAssStyleOpen(true)}
                      className={styles.assStyleBtn}>
                      <span>{tSubtitle("assStyleButton")}</span>
                      <Tag className={styles.assPresetTag}>
                        {tSubtitle(`assPreset${safeAssPreset.charAt(0).toUpperCase()}${safeAssPreset.slice(1)}`)}
                      </Tag>
                    </Button>
                  </Tooltip>
                )}

                {multiLanguageMode && (
                  <div className={styles.zipRow}>
                    <ToggleRow label={tTranslation("zipMultiLanguage")} tooltip={tTranslation("zipMultiLanguageTooltip")}>
                      <Switch size="small" checked={zipMultiLanguage} onChange={setZipMultiLanguage} disabled={isTranslating} aria-label={tTranslation("zipMultiLanguage")} />
                    </ToggleRow>
                  </div>
                )}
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
                        <ControlOutlined aria-hidden />
                        <Text strong>{t("advancedSettings")}</Text>
                      </Space>
                    ),
                    children: (
                      <AdvancedTranslationSettings
                        disabled={isTranslating}
                        customFileName={customFileName}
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
        </div>

        {/* Partial-failure panel: auto-retried once, still-failed lines kept originals */}
        <TranslateFailurePanel
          count={failedCount}
          lines={failedLines}
          failedLangs={failedLangs}
          reason={failedReason}
          disabled={isTranslating}
          onRetry={() => runRetry(() => (uploadMode === "single" ? runTranslation(performTranslation, sourceText) : runBatchTranslation(performTranslation, multipleFiles, readFile, tSubtitle("noFileUploaded"))))}
        />

        {/* Unified Bottom Output Workbench */}
        {uploadMode === "single" && (hasOutputCard || showExportedSummary) && (
          <div className={styles.resultSection} ref={resultRef}>
            {showExportedSummary && (
              <div
                className={styles.exportedBanner}
                style={{
                  borderColor: token.colorSuccessBorder,
                  borderInlineStart: `3px solid ${token.colorSuccess}`,
                }}>
                <CheckCircleFilled aria-hidden style={{ color: token.colorSuccess, fontSize: 16, flexShrink: 0 }} />
                <span className={styles.exportedSummary}>
                  {`${t("exportedFile")}: `}
                  {exportedSummaryLangs.map((code) => (
                    <Tag key={code} color="success" className={styles.exportedLangChip}>
                      {targetOptions.find((option) => option.value === code)?.label ?? code}
                    </Tag>
                  ))}
                </span>
              </div>
            )}

            {hasOutputCard && (
              <section className={styles.outputCard}>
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
                    {reviewLanguageLabel && effectiveView !== "extracted" && (
                      <Tag style={{ margin: 0 }}>{reviewLanguageLabel}</Tag>
                    )}
                    {canReview && reviewDraft && effectiveView !== "extracted" && (
                      <Tag color="processing" style={{ margin: 0 }}>
                        {tSubtitle("reviewEditedCount", { count: reviewDraft.editedCount })}
                      </Tag>
                    )}
                  </div>

                  <div className={styles.outputActions}>
                    {effectiveView === "extracted" ? (
                      <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={() => copyToClipboard(extractedText)}>
                        {t("copy")}
                      </Button>
                    ) : (
                      <>
                        <Button size="small" icon={<CopyOutlined aria-hidden />} onClick={handleCopyResult}>
                          {t("copy")}
                        </Button>
                        <Button type="primary" size="small" icon={<DownloadOutlined aria-hidden />} onClick={handleExportResult}>
                          {reviewDraft ? tSubtitle("reviewApplyDownload") : t("exportFile")}
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                <div className={styles.outputBody}>
                  {canReview && preview && (
                    <div style={{ display: effectiveView === "review" ? undefined : "none" }}>
                      <BilingualReviewPanel
                        embedded
                        sourceText={preview.sourceText}
                        sourceFormat={preview.sourceFormat}
                        translatedText={translatedText}
                        translatedFormat={preview.extension}
                        onApply={setTranslatedText}
                        languageLabel={reviewLanguageLabel}
                        languageCode={reviewLanguageLabel ? reviewLangCode : undefined}
                        onDraftChange={setReviewDraft}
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
                    <TextArea
                      value={extractedText}
                      dir="auto"
                      rows={10}
                      readOnly
                      aria-label={tTranslation("extractedText")}
                      className={styles.rawTextarea}
                    />
                  )}
                </div>
              </section>
            )}
          </div>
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
          autoWrap={assAutoWrap}
          onAutoWrapChange={setAssAutoWrap}
        />
      )}
    </Spin>
  );
};

export default SubtitleTranslator;
