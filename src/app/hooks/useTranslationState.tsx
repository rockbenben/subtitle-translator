"use client";

import { useState, useRef, useCallback } from "react";
import { App } from "antd";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { useLlmPresets } from "@/app/hooks/useLlmPresets";
import { usePromptPresets } from "@/app/hooks/usePromptPresets";
import { useGlossaryPresets } from "@/app/hooks/useGlossaryPresets";
import { useTranslationProgress, type BatchRunSummary } from "@/app/hooks/useTranslationProgress";
import {
  runReachabilityProbe,
  useTranslation,
  buildRuntimeConfig,
  defaultConfigs,
  findMethodLabel,
  getDefaultConfig,
  migrateConfig,
  resetConfigWithCredentials,
  PREFLIGHT_PROBE_METHODS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_USER_PROMPT,
  translateLines,
  type PipelineRuntimeConfig,
  type FailedLine,
  type TranslateBatchMeta,
  type TranslationConfig,
  type TranslationTiming,
} from "@/app/lib/translation";
import { type GlossaryTerm } from "@/app/lib/translation/glossary";
import { translationCache } from "@/app/lib/storage/indexedDBStorage";
// 浏览器专属的那几个(文件下载 / <input type=file> / 依赖 UI 文案的校验)
import { exportTranslationSettings, createSettingsFileInput } from "@/app/hooks/translation/settings";
import { validateTranslationInputs, pingSignature } from "@/app/hooks/translation/validation";
// 引擎侧:平台无关,与 CLI 共用同一份,一律从 lib/translation 取
import { DEFAULT_RETRY_COUNT, DEFAULT_RETRY_TIMEOUT, delay, isRetryableError, isDefiniteAuthFailure } from "@/app/lib/translation/retry";
import { type TranslationSettings } from "@/app/lib/translation/settingsSchema";
import { describeError, isAbortError, isCascadedAbort, isNetworkError } from "@/app/utils/errorUtils";
import { collidesWithSource, withoutSourceLanguage } from "@/app/utils/sourceLanguageRule";
import { useLanguageOptions } from "@/app/components/languages";
import { useTranslations } from "next-intl";

const DEFAULT_API = "gtxFreeAPI";

type TranslationConfigs = Record<string, TranslationConfig>;

type PerformTranslation = (sourceText: string, fileNameSet?: string, fileIndex?: number, totalFiles?: number, documentType?: "subtitle" | "markdown" | "generic") => Promise<void>;

// Engine types moved to lib/translation/pipeline.ts — re-exported here so
// existing importers (TranslateFailurePanel, tools) keep working unchanged.
// (曾经在这里转发 FailedLine / TranslateBatchMeta —— 引擎类型不该有两条活的
// 导入路径,消费方直接从 @/app/lib/translation 拿。见 translationLayerBoundary.test.ts)

type TranslationRuntimeConfig = PipelineRuntimeConfig;

const useTranslationState = () => {
  const { message } = App.useApp();
  const tLanguages = useTranslations("languages");
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const { sourceOptions } = useLanguageOptions();
  // The network seam: every wire request the pipeline makes goes through this,
  // so hook tests can swap the whole transport with one vi.mock of
  // "@/app/lib/translation". Passed down as PipelineDeps.translate.
  const { translate } = useTranslation();

  // State
  // 落盘,不是会话态:Advanced 面板里其余设置(retryCount / removeChars / …)全都
  // 落盘,只有它和 singleFileMode 重启回默认 —— 夹在一排持久设置中间,用户只会
  // 当成 bug(已被报)。关掉是【显式选择】,就该被记住。
  // 「关了忘了开」的解药【不是】自动开回来(自动改状态与"运行跑在点击那刻的快照"
  // 这条承诺打架,且与用户自己关掉不可区分),而是 ApiStatusBlock 里那个只在关闭
  // 时出现的「缓存已关」标签:一眼看得见,一下点得回来。
  const [useCache, setUseCache] = useLocalStorage<boolean>("translation-useCache", true);
  // Drawer for the full provider/model/prompt config surface. Replaces the
  // previous "Advanced" Tab; sits per-translator inside TranslationProvider.
  const [apiSettingsOpen, setApiSettingsOpen] = useState<boolean>(false);
  const [glossaryOpen, setGlossaryOpen] = useState<boolean>(false);
  // storedMethod = 用户真实选择(落盘);translationMethod = 当前生效值(派生)。
  const [storedMethod, setTranslationMethod] = useLocalStorage<string>("translation-method", DEFAULT_API);
  // storedMethod 不是当前 bundle 已知的 provider 时,仅本次渲染回退 DEFAULT_API,
  // 绝不写回 localStorage。⚠ 别落盘纠偏(旧做法 setTranslationMethod(DEFAULT_API)):
  // 遇到缺该 provider 的旧 bundle(缓存/灰度/回滚)会用 gtx **永久覆盖**用户的真实
  // 选择,正确 bundle 回来也回不去。纯派生让选择留在盘上,bundle 一对就恢复;已删
  // key 也只是显示成 gtx,不破坏数据。只有用户主动改选才写盘。
  const translationMethod = getDefaultConfig(storedMethod) ? storedMethod : DEFAULT_API;
  const [translationConfigs, setTranslationConfigs] = useLocalStorage<TranslationConfigs>("translation-configs", defaultConfigs as TranslationConfigs);
  const [systemPrompt, setSystemPrompt] = useLocalStorage<string>("translation-systemPrompt", DEFAULT_SYSTEM_PROMPT);
  const [userPrompt, setUserPrompt] = useLocalStorage<string>("translation-userPrompt", DEFAULT_USER_PROMPT);
  const [storedSourceLanguage, setSourceLanguage] = useLocalStorage<string>("translation-sourceLanguage", "auto");
  const [targetLanguage, setTargetLanguage] = useLocalStorage<string>("translation-targetLanguage", "zh");
  const [storedTargetLanguages, setStoredTargetLanguages] = useLocalStorage<string[]>("translation-targetLanguages", ["zh"]);
  const [removeChars, setRemoveChars] = useLocalStorage<string>("translation-removeChars", "");
  const [multiLanguageMode, setMultiLanguageMode] = useLocalStorage<boolean>("translation-multiLanguageMode", false);

  // 盘上的源语言就是唯一真相 —— 显示层、写路径、跑之前的校验与导出读的都是它。
  // ⚠ 这里【不】派生第二份「生效值」:曾经派生过(撞上单选目标时显示成
  // "auto"),盘上却留着用户自己选的那个码 —— 显示层按 auto 放行、写路径按
  // 具体码剔除,同一件事两套真相。理由见 utils/sourceLanguageRule 的文件头。
  const sourceLanguage = storedSourceLanguage;
  // 多语言目标列表同步剔除源语言，保证读边界绝对干净，无需 1 帧延迟的 useEffect 归一。
  const targetLanguages = withoutSourceLanguage(storedTargetLanguages, sourceLanguage);

  const setTargetLanguages = useCallback(
    (langs: string[] | ((prev: string[]) => string[])) => {
      if (typeof langs === "function") {
        setStoredTargetLanguages((prev) => withoutSourceLanguage(langs(prev), sourceLanguage));
      } else {
        setStoredTargetLanguages(withoutSourceLanguage(langs, sourceLanguage));
      }
    },
    [setStoredTargetLanguages, sourceLanguage],
  );
  const [retryCount, setRetryCount] = useLocalStorage<number>("translation-retryCount", DEFAULT_RETRY_COUNT);
  // Session memo of probe-validated config signatures (pingSignature). Lets
  // validate() skip re-probing a config it already reachability-checked this
  // session; a changed signature (new key/url/model/relay) re-probes at once.
  // useRef (not state) — no re-render needed; cleared on page refresh, which
  // re-validates once per session (so an endpoint that died gets re-checked).
  const validatedProbes = useRef<Set<string>>(new Set());
  // Per-request timeout in seconds (fetch signal setTimeout).
  const [requestTimeoutSec, setRequestTimeoutSec] = useLocalStorage<number>("translation-requestTimeoutSec", DEFAULT_RETRY_TIMEOUT);
  // User's own relay origin; empty = the built-in one. Global rather than
  // per-provider: one self-hosted Worker (scripts/llm-proxy-worker.js) serves
  // every provider under /api/{provider}, so setting it once redirects them
  // all. Rides the same path as retryCount/requestTimeoutSec — a hook-level
  // setting merged into runtimeConfig at translate time, which is what keeps
  // it under the run-snapshot rule (mid-run edits can't affect the live run).
  const [relayBase, setRelayBase] = useLocalStorage<string>("translation-relayBase", "");
  const [translatedText, setTranslatedText] = useState<string>("");
  // 语言配置【真的变了】的次数。预览译文由本 hook 自己清(见 handleLanguageChange
  // 等),但工具层可能还存着自己的派生产物 —— JSON 翻译器的 i18n 合并结果就是
  // 一例(combined 里内嵌了全部语种,移除一个语种后必须跟着作废)。
  //
  // 为什么是计数器而不是让工具层自己判断"变了没有":两边各判一次就会有两套
  // 判据,漂移出两种坏结果 —— 「没改也清」(导出入口消失,只能重跑整轮 N 语种
  // 翻译才能拿回来)与「改了没清」(导出含已移除语种的旧 combined)。
  // 判据只此一处:hook 决定变了就 +1,工具层跟着这个号走。
  const [languageConfigVersion, setLanguageConfigVersion] = useState(0);
  // Line-level soft-failure: lines still failing after retries exhaust.
  // UI shows Alert with retry button; cache hits skip re-translation.
  const [failedCount, setFailedCount] = useState<number>(0);
  const [failedLines, setFailedLines] = useState<FailedLine[]>([]);
  // Lang-level failures: in multi-language batch mode, codes of langs that
  // errored out entirely. Replaces noisy per-lang toasts. See md-translator #7.
  const [failedLangs, setFailedLangs] = useState<string[]>([]);
  // Representative raw API error from the last REAL soft-failure this run (e.g.
  // "[422] reasoning_effort is not supported with this model") — surfaced in the
  // failure panel so the user sees WHY, not just how many lines failed. Most
  // useful when a user opts into thinking on an unsupported custom model. Captured
  // at the soft-fail catch sites (auth/abort already filtered there); reset per run.
  const [failedReason, setFailedReason] = useState<string>("");
  const lastErrorRef = useRef<string | null>(null);
  // True once the current run records any soft line-failure — gates the single-file
  // success toast so we never say "完成" when the failure panel/warning is also showing.
  const runHadFailuresRef = useRef(false);
  // 同一事实的【可渲染副本】。ref 改动不触发 render,而进度条要靠它决定打绿色
  // 「翻译完成」还是琥珀「INCOMPLETE」—— 在 render 里读 ref 也不行:本仓开着
  // React Compiler,未被追踪的 ref 读会被错误记忆化。两者永远一起改。
  const [runHadFailures, setRunHadFailures] = useState(false);
  // True once ANY request in the current run hit a 429. Drives the context-path
  // auto-retry breather: a real rate-limit needs the long cool-off (the
  // provider's counter must reset), but a transient blip (5xx / network) does
  // not — so a cache-heavy re-run with a couple residual failures no longer
  // freezes at ~99% for a flat 10s when nothing was actually rate-limited.
  // Reset per run by clearFailures().
  const rateLimitedThisRunRef = useRef(false);

  const effectiveSystemPrompt = systemPrompt.trim() ? systemPrompt : DEFAULT_SYSTEM_PROMPT;
  const effectiveUserPrompt = userPrompt.trim() ? userPrompt : DEFAULT_USER_PROMPT;

  const {
    glossaryEnabled,
    setGlossaryEnabled,
    glossaryPresets,
    setGlossaryPresets,
    activeGlossaryPresetId,
    setActiveGlossaryPresetId,
    activeGlossaryPreset,
    createGlossaryPreset,
    deleteGlossaryPreset,
    renameGlossaryPreset,
    updateGlossaryPreset,
    getGlossaryTerms: getLiveGlossaryTerms,
  } = useGlossaryPresets();

  // run 内词汇表快照:cacheSuffix 在批次开始把词表哈希进缓存键,而 wire prompt
  // /违规检测/leak-through 逐请求实时读 —— 运行中切换或编辑词汇表会把【新词表
  // 引导的译文】缓存进【旧词表哈希】的键,切回旧词表后命中缓存重放错误术语
  // (IndexedDB 持久污染,只能清缓存解除)。runTranslation 开始建快照、结束
  // 失效:run 内首次读取某语言即固化,同一 run 里 prompt、违规检测、
  // leak-through 与缓存键看到同一份词表。非 run 路径(JSON 工具自带循环,
  // 不走 runTranslation)保持实时读,行为同前。
  const glossarySnapshotRef = useRef<Map<string, GlossaryTerm[]> | null>(null);
  const getGlossaryTerms = (targetLang: string): GlossaryTerm[] => {
    const snap = glossarySnapshotRef.current;
    if (!snap) return getLiveGlossaryTerms(targetLang);
    let terms = snap.get(targetLang);
    if (terms === undefined) {
      terms = getLiveGlossaryTerms(targetLang);
      snap.set(targetLang, terms);
    }
    return terms;
  };

  // Extracted concerns
  const { isTranslating, setIsTranslating, progressPercent, setProgressPercent, progressInfo, runContext, beginRun, setRunPhase, updateRunTarget, finishRun, recordTiming, abortControllerRef, disposedRef, makeUpdateProgress, resetProgress: resetProgressState, liveLinesStore, clearLiveLines, recordLiveLine, markLiveLinesFailed } = useTranslationProgress();
  const [batchSummary, setBatchSummary] = useState<BatchRunSummary | null>(null);

  // ─── 取消 ────────────────────────────────────────────────────────────────
  // 取消【完全复用】既有的级联中止链路:abort 本轮 controller → 在飞请求与
  // pRetry 的退避被当场叫醒 → 各处 signal 检查抛 "Translation aborted" →
  // 工具层 isCascadedAbort 静默。不新增任何"取消后的记账":
  //
  //   继续翻译 = 用户再点一次「翻译」,逐行缓存就是断点 —— 已译的行全部缓存
  //   命中、零请求回放;没译的行未命中、真正去翻。哪些要补由缓存未命中集合
  //   自动定义,所以取消时【没有】需要写对的状态,也就没有能写错的状态。
  //   (改了进缓存键的设置再继续 → 缓存失效 → 按新设置重翻,同样是对的。)
  //
  // cancelRequestedRef 存在的唯一理由:多语言/多文件循环每轮【新建】controller,
  // 光 abort 当前那个拦不住下一轮 —— 入口守卫要一个跨 controller 的旗标。
  const cancelRequestedRef = useRef(false);
  const [runCancelled, setRunCancelled] = useState(false);
  const resetProgress = () => {
    setRunCancelled(false);
    setBatchSummary(null);
    resetProgressState();
  };
  // 【凭据失败快停】—— 与 cancelRequestedRef 同构,理由也同构:一把坏 key 会让
  // 之后【每一个】语言/文件以同样方式死掉,而每轮 translateBatch 新建 controller,
  // pipeline 内部的 auth abort 只掐得断本轮,拦不住下一轮 —— 入口守卫同样需要一个跨 controller 的旗标。
  //
  // 没有它:过期 key + 5 个目标语言 = 5 轮注定失败的满并发请求,用户看着进度条把
  // 同一个错误重演五遍。CLI 侧同一判据早就有（scripts/cli.ts「凭据失败快停」），
  // 这里是网页端对齐它。
  //
  // ⚠ 存的是【原始错误】而不是布尔,因为入口守卫要把它原样抛出去。绝不能像
  // 取消那样抛级联标记("Translation aborted"):工具层对级联标记是【静默
  // continue】,而那条路径同时跳过了记账 —— hasFailedLang / setFailedLangs /
  // noteFileFailure 全都不会执行。后果是快停比不快停更糟:
  //   · 批量 10 个文件坏 key → 文件 1 记一次失败,2-10 静默跳过 → 末尾弹
  //     「已导出 (9/10)」而实际零下载;
  //   · 多语言 [zh,ja,ko] → ja/ko 既不进 failedLangs 又已被标记"已尝试",
  //     用户改好 key 点重试,scope 塌成 [zh],ja/ko 永远不会被翻译还弹绿色成功。
  // 抛原始 auth 错误则一切照旧记账,而"快"体现在【零请求】上 —— 这才是快停的
  // 本意。per-lang 的 toast 用的是 shared key,N 个语言只会显示一条。
  //
  // ⚠ 触发器是 isDefiniteAuthFailure(只认数值 401/403),【不是】isAuthError ——
  // 后者为兜住不返回 status 的 provider 还匹配消息子串("forbidden" 等),用它
  // 决定整轮生死太宽:一段含 "Forbidden" 的代理/挑战页 HTML 就能掐掉整个批量
  // 任务。宽判据只用于「这一行不重试」。两种错误代价不对称:该停没停 = 多打
  // 几轮无用请求(且现在会被正确记账);不该停停了 = 整批提前结束、用户从头再来。
  const authFailedRef = useRef<unknown>(null);
  // 预检探测有自己的 controller(validate 里),且发生在本轮 controller 建立之前;
  // 不挂进来的话,取消在探测期间(最长 requestTimeoutSec)是个空按钮。
  const preflightControllerRef = useRef<AbortController | null>(null);
  const isCancelRequested = () => cancelRequestedRef.current;
  const requestCancel = () => {
    cancelRequestedRef.current = true;
    setRunCancelled(true);
    abortControllerRef.current?.abort();
    preflightControllerRef.current?.abort();
    // toast 只确认"动作发生了"这一件事。"停在哪、还能不能续"由进度条的
    // STOPPED 态常驻着说 —— 那句话该留在屏幕上,而不是闪一下就没。
    message.info(tTranslation("translationCancelled"));
  };

  const { llmPresets, setLlmPresets, activeLlmPresetId, setActiveLlmPresetId, saveLlmPreset, loadLlmPreset, deleteLlmPreset, renameLlmPreset, updateLlmPreset } = useLlmPresets({
    translationConfigs,
    setTranslationConfigs,
  });

  const {
    promptPresets,
    setPromptPresets,
    activePromptPresetId,
    setActivePromptPresetId,
    savePromptPreset,
    loadPromptPreset,
    deletePromptPreset,
    renamePromptPreset,
    updatePromptPreset,
  } = usePromptPresets({
    effectiveSystemPrompt,
    effectiveUserPrompt,
    setSystemPrompt,
    setUserPrompt,
  });

  // Settings export/import
  const exportSettings = async (includeCredentials = false) => {
    try {
      await exportTranslationSettings({
        translationConfigs,
        systemPrompt: effectiveSystemPrompt,
        userPrompt: effectiveUserPrompt,
        translationMethod,
        // 导出的是盘上那份源语言 —— 也就是界面上显示的那一份。
        // ⚠ 别在这里「修正」成什么别的值:导出的是用户自己的选择,带着它走
        // 才回得去(目标也是原样,那对自相矛盾的组合也会原样带过去)。
        sourceLanguage,
        targetLanguage,
        targetLanguages,
        multiLanguageMode,
        llmPresets,
        activeLlmPresetId,
        promptPresets,
        activePromptPresetId,
        glossaryPresets,
        activeGlossaryPresetId,
        glossaryEnabled,
        retryCount,
        requestTimeoutSec,
        relayBase,
        removeChars,
      }, includeCredentials);
      message.success(tTranslation("exportSettingSuccess"));
    } catch (error) {
      console.error("Export settings error:", error);
      message.error(t("exportSettingError"));
    }
  };

  const importSettings = () => {
    return createSettingsFileInput((settings: TranslationSettings) => {
      const shareable = settings.kind === "shareable";
      if (settings.translationConfigs !== undefined) {
        const imported = settings.translationConfigs;
        setTranslationConfigs(shareable ? (local) => ({
          ...local,
          ...Object.fromEntries(Object.entries(imported).map(([method, config]) => [method, { ...local[method], ...config }])),
        }) : imported);
      }
      if (settings.systemPrompt !== undefined) setSystemPrompt(settings.systemPrompt);
      if (settings.userPrompt !== undefined) setUserPrompt(settings.userPrompt);
      if (settings.translationMethod !== undefined) setTranslationMethod(settings.translationMethod);
      // 源/目标语言照文件写进存储 —— 但撞上时源语言要退成 "auto"(自动识别),
      // 与交互里那条分支同一个取向(目标保留、源退让)。否则这份设置自己就
      // 带着一个「译文 = 原文」的语种,跑出来的是一份与原文一模一样的文件,
      // 还被记成成功导出。
      //
      // ⚠【退让只在单选目标真会被用到时发生】:多语模式跑的是目标列表,那个
      // 单选目标压根不参与翻译 —— 拿它当判据是拿一个不出场的东西说话,于是
      // 多语模式的设置文件一导入,用户的源语言就被改掉了(源语言在多语模式
      // 下是要真译的,换成自动识别会改变产物)。
      // ⚠ 而且只在【文件自己给了源语言】时才退:文件没提源语言,那是盘上
      // 用户自己的选择,导入不该顺手改它(哪怕它此刻与目标撞上了 —— 那由跑
      // 之前的校验明确拒绝,见 validateTranslationInputs)。
      // ⚠ 文件里的源语言若是空串,当 "auto"(自动识别)处理 —— 空串不是语言码,
      // 存进去之后每一轮都会被 checkLanguageSupport 挡下(一句英文的
      // "Invalid language code provided"),而没有哪条 UI 路径能把它修回来。
      const importedSource = settings.sourceLanguage === undefined ? storedSourceLanguage : settings.sourceLanguage || "auto";
      // 目标位放不下空串(目标必须是具体语种),空串按「这份文件没提目标」处理。
      const importedTarget = settings.targetLanguage === undefined || !settings.targetLanguage ? targetLanguage : settings.targetLanguage;
      // 这份设置自己的模式说了算(文件没写就沿用当前的)—— 判据是「这一轮真会
      // 译进去的目标集合」,不是界面此刻处于哪个模式。
      const importedMultiMode = settings.multiLanguageMode ?? multiLanguageMode;
      const importedSourceCollides = !importedMultiMode && settings.sourceLanguage !== undefined && collidesWithSource(importedTarget, importedSource);
      if (settings.sourceLanguage !== undefined || importedSourceCollides) setSourceLanguage(importedSourceCollides ? "auto" : importedSource);
      if (settings.targetLanguage !== undefined && settings.targetLanguage) setTargetLanguage(settings.targetLanguage);
      // 导入的目标列表要照导入后的【具体】源语言过一遍 —— 源语言不许同时当
      // 目标(见 withoutSourceLanguage),否则这份设置自己就带着一个
      // 「译文 = 原文」的语种。
      if (settings.targetLanguages !== undefined) {
        setStoredTargetLanguages(withoutSourceLanguage(settings.targetLanguages, importedSource));
      } else {
        // 文件没带列表也要过一遍 —— 盘上那份列表可能含导入后的源语言。
        setStoredTargetLanguages((prev) => withoutSourceLanguage(prev, importedSource));
      }
      if (settings.multiLanguageMode !== undefined) setMultiLanguageMode(settings.multiLanguageMode);
      if (settings.llmPresets !== undefined) {
        const imported = settings.llmPresets;
        setLlmPresets(shareable ? (local) => {
          const presets = new Map(local.map((preset) => [preset.id, preset]));
          for (const preset of imported) {
            presets.set(preset.id, { ...preset, config: { ...presets.get(preset.id)?.config, ...preset.config } });
          }
          return [...presets.values()];
        } : imported);
      }
      if (!shareable && settings.activeLlmPresetId !== undefined) setActiveLlmPresetId(settings.activeLlmPresetId);
      if (settings.promptPresets !== undefined) setPromptPresets(settings.promptPresets);
      if (settings.activePromptPresetId !== undefined) setActivePromptPresetId(settings.activePromptPresetId);
      if (settings.glossaryPresets !== undefined) setGlossaryPresets(settings.glossaryPresets);
      if (settings.activeGlossaryPresetId !== undefined) setActiveGlossaryPresetId(settings.activeGlossaryPresetId);
      if (settings.glossaryEnabled !== undefined) setGlossaryEnabled(settings.glossaryEnabled);
      if (settings.retryCount !== undefined) setRetryCount(settings.retryCount);
      if (settings.requestTimeoutSec !== undefined) setRequestTimeoutSec(settings.requestTimeoutSec);
      // sanitizeSettings 已经把非 http(s) 的 relayBase 丢掉了(它决定 apiKey
      // 发到哪台机器),到这里的值要么合法要么不存在。
      if (!shareable && settings.relayBase !== undefined) setRelayBase(settings.relayBase);
      if (settings.removeChars !== undefined) setRemoveChars(settings.removeChars);
      // 导入的源/目标语言或模式变化后，屏幕上的旧译文不再对应当前设置。
      // 这里原来直接写 state，绕过了 handleLanguageChange / 目标语言 wrapper，
      // 会留下旧结果与旧进度；只对语言相关设置复位，纯服务商/密钥导入保留结果。
      if (
        settings.sourceLanguage !== undefined ||
        settings.targetLanguage !== undefined ||
        settings.targetLanguages !== undefined ||
        settings.multiLanguageMode !== undefined
      ) {
        setTranslatedText("");
        resetRunStateForLanguageChange();
        // 导入是直接写 state 的(绕过了下面的 handleLanguageChange),所以这里
        // 自己报一次"语言配置变了" —— 工具层的派生产物要跟着作废。
        markLanguageConfigChanged();
      }
      message.success(tTranslation("importSettingSuccess"));
    }).then(() => true).catch((error) => {
      console.error("Import settings error:", error);
      message.error(tTranslation("importSettingError"));
      return false;
    });
  };

  // Config management
  // Value covers all TranslationConfig leaf types: primitives for scalar fields
  // (apiKey/temperature/useRelay/...) and Record<string, string> for thinkingEffort
  // (per-model effort level — entry presence = thinking on).
  const handleConfigChange = (method: string, field: string, value: string | number | boolean | Record<string, string>) => {
    setTranslationConfigs((prev) => {
      const existingConfig = prev[method];
      const defaultConfig = getDefaultConfig(method);

      const baseConfig = migrateConfig(existingConfig, defaultConfig);
      const next = { ...baseConfig, [field]: value } as TranslationConfig;

      // No need to strip thinking state on model switch — thinking is now
      // per-model (config.thinkingEffort record keyed by SKU), so each model's
      // state is independently preserved when switching back.

      return { ...prev, [method]: next };
    });
  };

  const resetTranslationConfig = (method: string) => {
    setTranslationConfigs((prevConfigs) => ({
      ...prevConfigs,
      [method]: resetConfigWithCredentials(prevConfigs[method], getDefaultConfig(method)),
    }));
  };

  // Pure function: Returns valid config without calling setState during render
  //
  // relayBase(全局设置)在这里并入 —— 这是「wire 会打到哪」的唯一咽喉:
  // 状态徽章 identity、Test、探测、翻译主链路全部从本函数取 config,合并放在
  // 消费端（曾漏掉过几处），放在这里则未来消费者天然拿到。写回无污染:
  // preset 保存读的是裸 translationConfigs,且 migrateConfig 的 defaults-key-only
  // 合并会把误入存储的 relayBase 剥掉(它不在任何 defaults 里)。
  const getSelectedConfig = (): TranslationConfig & { relayBase: string } => {
    // If selected translationMethod doesn't exist in defaults (e.g. stale key in localStorage like "aliyun" -> "qwenMt")
    let effectiveMethod = translationMethod;
    if (!getDefaultConfig(effectiveMethod)) {
      effectiveMethod = DEFAULT_API;
    }

    const existingConfig = translationConfigs[effectiveMethod];
    const defaultConfig = getDefaultConfig(effectiveMethod);

    // Merge defaults in without resetting user choices. migrateConfig is idempotent
    // and side-effect free — safe to call during render. localStorage gets
    // written back next time the user changes a setting.
    return { ...migrateConfig(existingConfig, defaultConfig), relayBase };
  };

  // Language management
  // 任何 source/target 变化都会让 translatedText invalidate——避免用户改了语言
  // 但屏幕上还显示旧译文,误以为切换没生效。
  const handleLanguageChange = (type: "source" | "target", value: string) => {
    // 多语言模式下跑的是目标列表,那个单选目标压根不参与翻译 —— 拿它跟源语言
    // 比是拿一个不出场的东西当判据:曾经会因此弹一句「源语言与目标语言相同」
    // (并不存在这回事)、把那个隐藏的目标顺手改掉、还把预览清空。多语模式下
    // 按列表判 —— 列表剔源语言由 withoutSourceLanguage 负责。
    const sameLanguageOther = multiLanguageMode ? undefined : type === "source" ? targetLanguage : sourceLanguage;
    if (sameLanguageOther !== undefined && value === sameLanguageOther) {
      if (type === "source") {
        const newTargetValue = value === "zh" ? "en" : "zh";
        setSourceLanguage(value);
        setTargetLanguage(newTargetValue);
        setStoredTargetLanguages((prev) => withoutSourceLanguage(prev, value));
        message.error(`${tTranslation("sameLanguageTarget")} ${newTargetValue === "zh" ? tLanguages("zh") : tLanguages("en")}`);
      } else {
        setTargetLanguage(value);
        setSourceLanguage("auto");
        message.error(`${tTranslation("sameLanguageSource")} ${tLanguages("auto")}`);
      }
      setTranslatedText("");
      resetRunStateForLanguageChange();
      markLanguageConfigChanged();
      return;
    }
    if (type === "source" && value !== sourceLanguage) {
      setSourceLanguage(value);
      setStoredTargetLanguages((prev) => withoutSourceLanguage(prev, value));
      setTranslatedText("");
      resetRunStateForLanguageChange();
      markLanguageConfigChanged();
    } else if (type === "target" && value !== targetLanguage) {
      setTargetLanguage(value);
      setTranslatedText("");
      resetRunStateForLanguageChange();
      markLanguageConfigChanged();
    }
  };

  const handleSwapLanguages = () => {
    // 目标位只接受具体语种，多语言模式也没有单一目标可供交换。
    if (sourceLanguage === "auto" || multiLanguageMode || isTranslating) return;

    const previousSource = sourceLanguage;
    setSourceLanguage(targetLanguage);
    setTargetLanguage(previousSource);
    setStoredTargetLanguages((prev) => withoutSourceLanguage(prev, targetLanguage));
    setTranslatedText("");
    resetRunStateForLanguageChange();
    markLanguageConfigChanged();
  };

  // Validation — 设计要点(踩坑后留,改之前先理解):
  // 1. 不碰 isTranslating:由调用方(runTranslation/handleMultipleTranslate)的
  //    try/finally 统一管;这里自己开关会与外层冲突,触发 progress modal 闪烁。
  // 2. 语言不支持只报错,不自动改 translationMethod(旧版偷偷 fallback 到
  //    DEFAULT_API,用户察觉不到 method 被换);换语言还是换 method 交给用户。
  // 3. test ping 只对 PREFLIGHT_PROBE_METHODS(免费共享 / 自托管本地,可用性
  //    不稳且探测免费)提前探测;付费 API 假定 key 可用,出错让翻译请求自己报。
  //    成员清单与判据都在 registry.ts 那个集合的注释里 —— 这里【不再罗列】,
  //    抄一份名字到注释里的下场是它已经漏掉过 edgeFreeAPI。
  // 4. ping 失败只有 deeplx 自动 fallback(自托管代理最易配错/挂);其余成员
  //    失败通常是真问题(key 错、服务真不可用),fallback 没意义。
  const validate = async (plannedTargets = scopeTargetLangs(targetLanguages)) => {
    // 每轮 run 的唯一共用入口(runTranslation 与三个工具的自有循环都先走这里):
    // 上一轮的取消旗标在此复位,新一轮才起得来。
    cancelRequestedRef.current = false;
    if (multiLanguageMode && plannedTargets.length === 0) {
      message.error(tTranslation("noTargetLanguage"));
      return false;
    }
    const config = getSelectedConfig();

    // Sync validation: creds + language support. Extracted to a pure function
    // (hooks/translation/validation.ts) so it's unit-testable without React.
    // targetLanguages is retry-scoped: a failure-panel retry only runs its scoped
    // subset (failed + newly-added langs), so a lang excluded from the retry (e.g.
    // an already-succeeded lang unsupported by a newly selected method) must not
    // hard-block it. No-op on a normal run.
    const syncResult = validateTranslationInputs({
      config,
      method: translationMethod,
      sourceLanguage,
      targetLanguage,
      multiLanguageMode,
      targetLanguages: plannedTargets,
    });
    if (!syncResult.ok) {
      if ("errorKey" in syncResult) {
        message.error(tTranslation(syncResult.errorKey));
      } else if (syncResult.errorMessage) {
        message.error({ content: syncResult.errorMessage, duration: 10 });
      }
      return false;
    }

    if (PREFLIGHT_PROBE_METHODS.has(translationMethod)) {
      // Pre-flight reachability gate, skipped when THIS exact config was already
      // probe-validated this session — keyed by credential signature (changing
      // key/url/model/relay re-probes at once). validate() runs only on translate,
      // so editing the key never probes mid-typing.
      const sig = pingSignature(translationMethod, config);
      if (!validatedProbes.current.has(sig)) {
        {
          // translategemma 不再有专属健康检查(曾 GET {base}/models):部分
          // LM Studio 版本根本不路由该端点("Unexpected endpoint... Returning
          // 200 anyway",且 fallback 响应无 CORS 头),服务器明明活着、Test
          // 也通过,翻译却被探测硬阻断 —— "Test 与翻译走不同请求"的分裂
          // 已经第二次咬人(第一次是 URL 规范化不一致)。现在与其它方法
          // 一样走真实翻译探测(runReachabilityProbe → /v1/completions),
          // 和 Test 按钮完全同一条 wire 路径,超时同样吃 requestTimeoutSec
          // (兼容 JIT 装载模型的慢冷启)。
          //
          // Bound the probe: unlike per-line translation it has no timeout of its
          // own, so a hanging / black-hole endpoint (esp. a user-typed llm URL)
          // could stall the whole run at "validating" forever. Use the user's
          // per-request timeout as the ceiling; an abort is non-retryable → blocks.
          const tempSystemPrompt = translationMethod === "llm" ? effectiveSystemPrompt : undefined;
          const tempUserPrompt = translationMethod === "llm" ? effectiveUserPrompt : undefined;
          const probeController = new AbortController();
          const probeTimeout = setTimeout(() => probeController.abort(), requestTimeoutSec * 1000);
          // 挂给 requestCancel:探测发生在本轮 controller 建立之前,是整条链路里
          // 唯一不受 abortControllerRef 管辖的等待。
          preflightControllerRef.current = probeController;
          setRunPhase("probing");
          try {
            await runReachabilityProbe(translationMethod, config, tempSystemPrompt, tempUserPrompt, probeController.signal);
          } catch (error) {
            // 用户在探测中途点了取消:这个 AbortError 是取消【造成的】,不是服务
            // 不可达 —— 走下面的硬阻断会弹"服务不可用"红条,把用户自己的动作说成
            // 一次故障(requestCancel 已弹过取消提示)。静默收工。
            if (cancelRequestedRef.current || disposedRef.current) return false;
            // Smart gate: HARD-BLOCK when retrying wouldn't help — the same
            // errors the per-line translation gives up on (auth / CORS-needs-relay
            // / abort/timeout, via isRetryableError), PLUS status-less network
            // errors (connection refused / unreachable, via isNetworkError).
            // The network case is the probe's PRIMARY documented scenario
            // ("server not running / wrong URL" per PREFLIGHT_PROBE_METHODS) but
            // isRetryableError classifies status-less errors as retryable, so
            // without the explicit check a dead LM Studio/Ollama or a blocked
            // gtx endpoint sailed through to a fully doomed multi-minute run.
            // Transient reachable-but-busy failures (429 / 5xx) still PROCEED:
            // a single-shot probe must not be stricter than the per-line
            // pRetry + soft-fail.
            //
            // deeplx is the exception — it's a flaky public proxy whose safety net
            // IS the auto-switch to the free GTX default, so ANY probe failure
            // (even transient) should fall back rather than proceed-and-soft-fail.
            if (!isRetryableError(error) || isNetworkError(error) || translationMethod === "deeplx") {
              // 这一分支【会替用户改 provider】—— 唯一会自动切换的是 deeplx
              // (公共代理不稳,安全网就是回落免费 GTX)。
              const autoSwitched = translationMethod === "deeplx";
              if (autoSwitched) setTranslationMethod(DEFAULT_API);
              // ⚠ Footgun: setState is async; below this line `translationMethod` in
              // this scope still reads the old value (deeplx). Safe because we
              // immediately `return false`.
              //
              // 一条通用文案 + findMethodLabel(registry 单一事实源)，不需要 per-service
              // 映射表:新方法进 PREFLIGHT_PROBE_METHODS 自动拿到带
              // 自己名字的提示，不存在"忘了给某家写文案"这类漏项（手工表必然漏项）。
              //
              // ⚠ 但【发生了自动切换】必须说出来,否则就是替用户改了 provider
              // 却让他以为还在用原来那个:下一次翻译会把整份文档发往 GTX 的公共
              // 免费端点 —— 一次他从未被告知的 provider/隐私变更。收敛成通用
              // 文案时丢过这句(旧的 deepLXUnavailable 里写着「已自动切换至
              // GTX API (Free)」),这里补回。判据绑在【切换动作】上而不是服务名,
              // 所以将来任何服务加了自动回落都会自动拿到正确文案。
              const content = autoSwitched
                ? tTranslation("serviceUnavailableSwitched", { service: findMethodLabel(translationMethod), fallback: findMethodLabel(DEFAULT_API) })
                : tTranslation("serviceUnavailable", { service: findMethodLabel(translationMethod) });
              message.open({ type: "error", content, duration: 10 });
              return false;
            }
            // Transient → don't block, don't cache; the per-line retry handles it
            // and the next run re-probes for a clean pass.
            console.warn(`Reachability probe for ${translationMethod} hit a retryable error; proceeding (per-line retry will handle it).`, error);
            return true;
          } finally {
            clearTimeout(probeTimeout);
            preflightControllerRef.current = null;
            setRunPhase("translating");
          }
        }
        // Clean success → remember for this session (skip re-probe on repeat runs).
        validatedProbes.current.add(sig);
      }
    }

    return true;
  };

  // ─── Engine delegation ───────────────────────────────────────────────────
  // The actual translation machinery (per-line retry/backoff, 429 gate,
  // context-aware batching, cluster retry, soft-fail) lives in
  // lib/translation/pipeline.ts — platform-agnostic, shared with the CLI.
  // The wrappers below only wire browser concerns in: IndexedDB cache,
  // progress state, antd toasts, failure-panel state, unmount/cancel refs.

  // 429 冷却提示 —— keyed toast:同一波并发只弹一次(pipeline 侧 startedCooldown 已去重)。
  const notifyRateLimit = () => {
    rateLimitedThisRunRef.current = true;
    setRunPhase("rateLimited");
    message.warning({ content: tTranslation("rateLimitCooldown"), key: "rate-limit-cooldown", duration: 5 });
  };

  // Main translation function.
  // 这是【所有】工具的唯一翻译入口 —— 包括自带遍历逻辑的 JSONTranslator
  // (收集 values+回写器 → 本函数 → 逐槽位写回)。曾经存在的单行入口
  // (translateSingleWithGlossary)把并发/节流/进度/失败收集还给调用方,
  // 调用方长成第二个 pipeline 并真的漂移过(delayTime),已随 JSONTranslator
  // 迁移一并删除。别再为"就翻一行"开新口子。
  const translateBatch = async (
    contentLines: string[],
    translationMethodArg: string,
    currentTargetLang: string,
    fileIndex: number = 0,
    totalFiles: number = 1,
    documentType?: "subtitle" | "markdown" | "generic",
    meta?: TranslateBatchMeta & { onTiming?: (timing: TranslationTiming) => void },
    // 翻译单元互相独立、必须逐单元往返(JSON 值)时置 true。它压住【两条】批处理
    // 路径,不止一条:组装线剥 chunkSize 挡住 chunk,引擎的 `!config.independent`
    // 挡住 LLM 上下文 marker 批 —— 后者的分支排在 chunkSize 之前,只剥 chunkSize
    // 对 LLM provider 完全无效(上线过的那个 bug 就是这个心智模型的产物)。
    // chunk 的 join/split 对齐对独立单元是静默数据损坏。CLI 壳同一开关,
    // 细节见 PipelineRuntimeConfig.independent。
    independent: boolean = false,
  ) => {
    const config = getSelectedConfig();

    try {
      if (!contentLines.length) return [];

      // Provider 已卸载 / 用户已取消:不再开启新 run(多语言/多文件循环每轮都会
      // 走到这里【新建】controller,单靠 abort 旧 controller 拦不住后续轮次 ——
      // 这正是 cancelRequestedRef 存在的理由)。这两种是用户/环境主动终止,
      // 工具层静默 continue 是对的。
      if (disposedRef.current || cancelRequestedRef.current) throw new Error("Translation aborted");
      // 本轮已确认凭据失效:抛【原始 auth 错误】,不是级联标记 —— 理由见
      // authFailedRef 的注释(级联标记那条路径连带跳过了失败记账)。
      if (authFailedRef.current) throw authFailedRef.current;

      // Initialize new abort controller for this translation batch. The
      // pipeline chains its own run controller off this signal — auth errors
      // cascade inside the pipeline; requestCancel aborts this one.
      const runController = new AbortController();
      abortControllerRef.current = runController;

      // systemPrompt stays the BASE prompt — the pipeline appends the
      // per-request glossary block (filtered to the terms each text contains).
      // 组装线与 CLI 共用 buildRuntimeConfig;globals 的键由 RuntimeGlobals
      // 强制列全 —— 新增全局旋钮时这里不改就编译不过。
      const runtimeConfig: TranslationRuntimeConfig = buildRuntimeConfig({
        translationMethod: translationMethodArg,
        targetLanguage: currentTargetLang,
        sourceLanguage,
        useCache,
        config,
        globals: { systemPrompt: effectiveSystemPrompt, userPrompt: effectiveUserPrompt, retryCount, requestTimeoutSec, relayBase },
        independent,
      });

      const targetIndex = activeTargetLangsRef.current.indexOf(currentTargetLang);
      const targetCount = targetIndex >= 0 ? activeTargetLangsRef.current.length : 1;
      updateRunTarget({
        fileName: totalFiles > 1 ? meta?.fileName : undefined,
        fileIndex: totalFiles > 1 ? fileIndex + 1 : undefined,
        totalFiles: totalFiles > 1 ? totalFiles : undefined,
        targetLang: currentTargetLang,
        targetIndex: targetIndex >= 0 ? targetIndex + 1 : 1,
        targetCount,
      });
      const updateProgress = makeUpdateProgress(fileIndex, totalFiles, Math.max(0, targetIndex), targetCount);
      const outcome = await translateLines(
        contentLines,
        runtimeConfig,
        {
          cache: translationCache,
          translate,
          signal: runController.signal,
          shouldStop: () => disposedRef.current,
          onProgress: updateProgress,
          onTiming: (timing) => {
            recordTiming(timing);
            meta?.onTiming?.(timing);
          },
          onRateLimit: notifyRateLimit,
          getGlossaryTerms,
          // Carry the run-scoped 429 memory across per-file/per-lang pipeline
          // calls (reset by clearFailures) — keeps the context path's breather
          // long only when this RUN actually got throttled.
          rateLimitedEarlier: rateLimitedThisRunRef.current,
        },
        documentType,
        meta,
      );

      if (outcome.rateLimited) rateLimitedThisRunRef.current = true;
      // 原因记忆是【run 级】的,不是单次调用级:记在出错当刻,与本次调用是否
      // 留下失败行无关。多语言运行里 zh 的 422 可能被半窗 gap-retry 救回(该
      // 次调用零失败),而后面 ja 撞的是「200 但标记被丢」的抽取缺口 —— 那条
      // 路径根本不抛异常,lastError 为空。只在「本次有失败」时才记原因的话,
      // 失败面板就会显示「N 行失败」却没有 WHY,而这一轮唯一可诊断的错误
      // (422)已经被丢掉了。
      if (outcome.lastError !== undefined) {
        // Raw error → localized reason at the UI boundary (single i18n home).
        lastErrorRef.current = describeError(outcome.lastError, tTranslation);
      }
      // Surface failures via the failure-panel state (same channel all paths used).
      if (outcome.failures.length > 0) {
        runHadFailuresRef.current = true;
        setRunHadFailures(true);
        setFailedCount((prev) => prev + outcome.failures.length);
        setFailedLines((prev) => [...prev, ...outcome.failures]);
        // 重试的文件维范围读的就是这些 file —— 行级软失败【不会】走 noteFileFailure
        // (那个记的是"整个文件失败"),两路都记才凑得齐"哪些文件还需要再试"。
        for (const f of outcome.failures) noteFailedFile(f.file, f.lang ? [f.lang] : []);
        // 实时面板把已上屏的槽按 index 标记为「未译出」。绝大多数失败行压根
        // 没上过屏(引擎不发射失败行),markLiveLinesFailed 对它们是 no-op;
        // 真正要处理的是【先成功后作废】的槽 —— 上下文路径补发过缓存命中的
        // 行、随后整批 purge 重译又失败,面板上那一行必须翻成琥珀,不能留着
        // 一份看起来译好了的旧译文。
        // ⚠ 只喂【本次 outcome】的 failures,不是累计值:index 是文件内下标,
        // 多语言/多文件循环里换个文件就换了一套坐标,喂累计值会照着上一个
        // 文件的下标去标本文件的行。
        markLiveLinesFailed(outcome.failures.map((f) => f.index).filter((i): i is number => i !== undefined));
        if (lastErrorRef.current) setFailedReason(lastErrorRef.current);
      }

      // collectSoftFilled 由 translateLines 自己填(见 pipeline 的薄包装),
      // 这里不再重复一份 —— 两处填同一个 Set 只会让"谁负责"变模糊。
      return outcome.lines;
    } catch (error) {
      console.error("Error translating content:", error);
      // 记在【抛出去之前】:调用方的 per-lang catch 会把它记进 failedLangs 并
      // 弹一次 toast(那是对的,用户要知道原因),下一个语言在入口就死掉、零请求,
      // 但同样会被记账 —— 存错误本身,入口守卫原样抛它。
      // ⚠ 判据是 isDefiniteAuthFailure(只认 401/403)而【不是】isAuthError:
      // 后者为兜住不返回 status 的 provider 还匹配消息子串,用它决定整轮生死
      // 会让一段含 "Forbidden" 的代理/挑战页 HTML 提前终止整个批量任务。
      // 单行不重试仍走宽判据 —— 两种代价不对称,详见 isDefiniteAuthFailure。
      if (isDefiniteAuthFailure(error)) authFailedRef.current = error;
      throw error;
    }
  };

  // Reset all soft-failure state. Used at the start of every run, and exposed so the
  // failure panel's close button lets the user dismiss a handled failure outright.
  const clearFailures = () => {
    setFailedCount(0);
    setFailedLines([]);
    setFailedLangs([]);
    setFailedReason("");
    activeTargetLangsRef.current = [];
    lastErrorRef.current = null;
    runHadFailuresRef.current = false;
    setRunHadFailures(false);
    rateLimitedThisRunRef.current = false;
    // 凭据失败记忆是【本轮】的:用户改完 key 再点翻译,新一轮从干净状态开始
    // (三个工具都在开跑时清失败面板)。不清的话改对了 key 也永远跑不动。
    authFailedRef.current = null;
    // Fresh (non-retry) run: also reset the attempted-lang memory backing retry
    // scoping. A scoped retry keeps it — that's what lets the NEXT retry tell
    // "succeeded earlier this cycle" (attempted, no failures) from "never ran"
    // (added by the user after the failed run).
    if (!retryTargetLangsRef.current) attemptedLangsRef.current = new Set();
    // 文件维同一套规矩:失败集每个周期重数,而"跑过没有"的记忆要活过 scoped 重试
    // —— 否则第二次重试会把上一轮成功的文件重新算成"从没跑过"，又全量下一遍。
    failedFileNamesRef.current = new Set();
    fileScopeBlindRef.current = false;
    if (!isScopedRetry()) completedFileLangsRef.current = new WeakMap();
  };

  // 语言配置变了，上一轮的完成/失败状态就不再对应当前设置。单语言切换由
  // handleLanguageChange 清结果，这里补上进度条与失败面板（也覆盖多语言目标
  // 列表的增删）——否则结果已经清空，界面还顶着「DONE 100%」或旧语种的失败面板。
  const resetRunStateForLanguageChange = () => {
    resetProgress();
    clearFailures();
  };
  // 「语言配置真的变了」的唯一出口。谁改的语言(单选、弹层、导入)都走这里报一次,
  // 工具层据此作废自己的派生产物 —— 判据只有这一处。
  const markLanguageConfigChanged = useCallback(() => setLanguageConfigVersion((v) => v + 1), []);
  const handleTargetLanguagesChange = (langs: string[]) => {
    // 源语言不许留在目标列表里(见 withoutSourceLanguage)。剔的是盘上那一个
    // 源语言 —— 与显示层、导出、跑之前那几层同源。
    const next = withoutSourceLanguage(langs, sourceLanguage);
    // 弹层里点「应用」但选择没变时不该作废屏幕上的译文（新数组只是引用不同）。
    if (next.length === targetLanguages.length && next.every((lang, i) => lang === targetLanguages[i])) return;
    setTargetLanguages(next);
    // 目标语言集合变了，translatedText 可能是旧预览语种；留着会让「选英文却看到
    // 中文结果」这种状态继续显示。清掉预览，用户重新点击翻译即可。
    setTranslatedText("");
    resetRunStateForLanguageChange();
    markLanguageConfigChanged();
  };
  const handleMultiLanguageModeChange = (value: boolean) => {
    if (value === multiLanguageMode) return;
    setMultiLanguageMode(value);
    // 单/多语言模式切换同样会改变“当前结果代表哪种选择”，不能保留旧预览。
    setTranslatedText("");
    resetRunStateForLanguageChange();
    markLanguageConfigChanged();
  };

  // Let a component-level performTranslation flag a HARD failure it handled itself
  // (e.g. a whole target language threw — see MD/Subtitle per-lang catch). The hook's
  // line-level soft-fail sites set runHadFailuresRef directly; this covers the rest so
  // runTranslation's return value reflects ALL failures, not just line failures.
  const markRunHadFailures = () => {
    runHadFailuresRef.current = true;
    setRunHadFailures(true);
  };

  // 文件级失败计数:runBatchTranslation 开始时重置、结束时读取以决定汇总 toast;单文件
  // 路径也会写,但不读,无副作用。【记一次文件级失败,只走这一个入口】—— 此前工具页里是
  // 两套并行记账:failedFilesRef 只喂末尾的汇总 toast,markRunHadFailures 才是进度条能看见
  // 的信号,结果批量里第一个文件格式不支持时只 bump 了 ref,进度条照样打绿色「翻译完成
  // 100%」,正压在「已导出 (4/5)」上面。合成一个函数,漏不掉。
  const failedFilesRef = useRef(0);
  const noteFileFailure = (file?: string, langs: readonly string[] = []) => {
    if (batchTaskRef.current) batchTaskRef.current.fileFailed = true;
    else failedFilesRef.current++;
    noteFailedFile(file, langs, true);
    // ZIP 保存失败时，包内语言都没有产物；只记文件名会漏掉已译成功的那些语言。
    if (langs.length > 0) setFailedLangs((prev) => Array.from(new Set([...prev, ...langs])));
    markRunHadFailures();
  };

  /**
   * 一个目标语言整体失败(硬失败)的统一记账:去重记入 failedLangs、标记本轮有失败、一条按
   * key 合并的 toast(N 个语言失败只占一条,失败面板里有完整列表)。级联中止(同伴的 auth
   * 错误已掐断 controller,真正的错误由那个同伴抛出)不算失败,返回 false。
   * `detail` 覆盖默认正文「<错误> <语言> 翻译失败」(字幕双语产物用它换成双语提示);
   * 网络/超时这两种友好文案已经表达了"失败",不再拼后缀。
   * `file` 是【当前正在跑的那个文件名】—— 重试的文件维范围靠它把「哪个文件需要重跑」
   * 说清楚;不传则整个周期退回全量重跑(见 fileScopeBlindRef)。
   */
  const reportLangFailure = (error: unknown, lang: string, detail?: string, file?: string): boolean => {
    console.error(`Error translating to ${lang}:`, error);
    if (isCascadedAbort(error)) return false;
    markRunHadFailures();
    noteFailedFile(file, [lang]);
    setFailedLangs((prev) => (prev.includes(lang) ? prev : [...prev, lang]));
    const friendly = isNetworkError(error) ? tTranslation("networkUnavailable") : isAbortError(error) ? tTranslation("translationTimeout") : null;
    const langLabel = sourceOptions.find((o) => o.value === lang)?.label || lang;
    const content = friendly ? `${friendly} (${langLabel})` : (detail ?? `${describeError(error, tTranslation)} ${langLabel} ${tTranslation("translationError")}`);
    message.error({ content, key: "translate-lang-fail", duration: 10 });
    return true;
  };

  // Synchronous read of the run's failure flag. Tools that drive their OWN translation
  // loop (e.g. JSONTranslator) can't use runTranslation's boolean return, so they read
  // this directly after the loop to gate their success toast against the failure panel.
  const hadRunFailures = () => runHadFailuresRef.current;

  // ─── Retry scoping ──────────────────────────────────────────────────────
  // When set, a tool's target-language loop is restricted to these langs so the
  // failure panel's "再试一次" only re-processes languages that still need work.
  // Successful langs are otherwise re-walked from cache AND (in batch export)
  // re-downloaded on every retry — pure waste when a single lang's few lines are
  // all that's left. Null outside a runRetry()-wrapped retry, so the normal
  // translate button is completely unaffected.
  const retryTargetLangsRef = useRef<string[] | null>(null);

  // Legacy callers can report a file name without its File object. If the
  // name is unavailable, retry every file to avoid skipping a failure.
  const failedFileNamesRef = useRef(new Set<string>());
  const fileScopeBlindRef = useRef(false);

  // Track complete pairs by File identity. A replacement with the same name
  // starts fresh, and an interrupted run leaves unfinished languages pending.
  const completedFileLangsRef = useRef(new WeakMap<File, Set<string>>());
  const batchTaskRef = useRef<{ file: File; langs: string[]; failed: Set<string>; fileFailed: boolean } | null>(null);
  const activeTargetLangsRef = useRef<string[]>([]);
  const retryRequestedRef = useRef(false);

  const noteFailedFile = (file?: string, langs: readonly string[] = [], fileSummary = false) => {
    const task = batchTaskRef.current;
    if (!file) {
      fileScopeBlindRef.current = true;
    } else if (task?.file.name === file) {
      // Tools report per-language failures first and then summarize the file.
      // That summary must not turn precise failures into a whole-file retry.
      if (fileSummary && langs.length === 0 && task.failed.size > 0) return;
      for (const lang of langs.length ? langs : task.langs) {
        task.failed.add(lang);
        completedFileLangsRef.current.get(task.file)?.delete(lang);
      }
    } else {
      failedFileNamesRef.current.add(file);
    }
  };

  const recordBatchTarget = (lang: string) => {
    const task = batchTaskRef.current;
    if (!task || task.failed.has(lang)) return;
    const completed = completedFileLangsRef.current.get(task.file) ?? new Set<string>();
    completed.add(lang);
    completedFileLangsRef.current.set(task.file, completed);
  };

  // Langs actually dispatched since the last fresh (non-retry) run — recorded by
  // getActiveTargetLangs, reset by clearFailures. Distinguishes "succeeded" (was
  // attempted, not in the failed set) from "never ran" (added by the user between
  // the failed run and the retry): without it a scoped retry silently drops
  // newly added languages.
  const attemptedLangsRef = useRef<Set<string>>(new Set());

  // The languages that FAILED this cycle: union of lang-level failures (a whole
  // lang errored) and the per-line failures' tagged langs. runRetry augments this
  // with never-attempted langs to form the full retry scope. Read at retry time,
  // BEFORE the wrapped run clears failure state.
  const failedTargetLangs = (): string[] => Array.from(new Set<string>([...failedLangs, ...failedLines.map((l) => l.lang).filter((l): l is string => !!l)]));

  // Narrow a run's target languages to the active retry set. No-op on a first run.
  // Falls back to the full list if the filter would empty it — never turns a real
  // run into a no-op. Internal — tools go through getActiveTargetLangs (validate
  // also applies it so a retry is validated against the langs it will actually run).
  const scopeTargetLangs = (langs: string[]): string[] => {
    if (!retryTargetLangsRef.current) return langs;
    const scoped = langs.filter((l) => retryTargetLangsRef.current!.includes(l));
    return scoped.length > 0 ? scoped : langs;
  };

  // Single home for "the languages this run should process": the mode branch reads
  // hook-owned state, so it lives here instead of being re-derived in every tool.
  // During a failure-panel retry (runRetry) the list is narrowed to the langs that
  // still need work. On a normal run scoping is a no-op.
  const getActiveTargetLangs = (): string[] => {
    const task = batchTaskRef.current;
    const targets = multiLanguageMode ? targetLanguages : [targetLanguage];
    const langs = task?.langs ?? scopeTargetLangs(targets);
    activeTargetLangsRef.current = langs;
    for (const lang of langs) attemptedLangsRef.current.add(lang);
    return langs;
  };

  // True while a runRetry-wrapped rerun is in flight, on 【either】 dimension.
  // Tools use it to preserve instead of reset their previous results (result
  // preview, per-lang exports) and to name the retry ZIP — all of which are
  // equally wrong on a file-scoped retry.
  const isScopedRetry = () => retryRequestedRef.current;

  // 批量循环真正要走的文件:重试周期里只留有失败记录的 + 还没跑过的。非重试运行
  // (用户直接点「翻译」)原样全走 —— 那是显式意图,重下一遍说得通。
  //
  // ⚠ 这里【不】套用语言维那条「筛空了就退回全集」的兜底。筛空意味着失败那个文件
  // 已经被用户从列表里删掉了,退回全集等于把 390 个文件重新下一遍 —— 正是本函数要
  // 消灭的行为。跑零个才是对的:失败面板随本轮 clearFailures 一起消失,那件事已经不
  // 在列表里了(有意不给「没有需要重试的文件」这类提示,19 语种换不来一次误解)。
  const planBatch = (files: File[]) => {
    const targets = multiLanguageMode ? targetLanguages : [targetLanguage];
    if (!isScopedRetry()) return files.map((file) => ({ file, langs: targets }));
    return files.flatMap((file) => {
      const completed = completedFileLangsRef.current.get(file);
      const retryWholeFile = fileScopeBlindRef.current || failedFileNamesRef.current.has(file.name);
      const langs = retryWholeFile ? targets : targets.filter((lang) => !completed?.has(lang));
      return langs.length > 0 ? [{ file, langs }] : [];
    });
  };

  // Wrap the failure panel's retry so only languages that still need work re-run:
  // the failed set plus anything never attempted this cycle (langs the user added
  // after the failed run — filtering to failed alone would silently drop them).
  // The scope is PINNED here rather than derived per file, because the run itself
  // marks langs attempted (a multi-file retry would otherwise narrow after file 1).
  // Captured up front (the wrapped run clears failure state via clearFailures),
  // then always cleared — a throwing retry can't leave it stuck on.
  const runRetry = async (retryFn: () => Promise<unknown> | unknown): Promise<void> => {
    retryRequestedRef.current = true;
    const failed = failedTargetLangs();
    const base = multiLanguageMode ? targetLanguages : [targetLanguage];
    const scope = base.filter((lang) => failed.includes(lang) || !attemptedLangsRef.current.has(lang));
    retryTargetLangsRef.current = scope.length > 0 ? scope : null;
    try {
      await retryFn();
    } finally {
      retryRequestedRef.current = false;
      retryTargetLangsRef.current = null;
    }
  };

  // 翻译进行中组件被卸载(用户导航离开)—— 工具层的批量循环靠它跳过失效的
  // 汇总 toast(antd message 挂在应用根上,会弹在用户切去的页面)和后续文件。
  const isDisposed = () => disposedRef.current;

  // Translation handlers
  // Returns true when the run fully succeeded (no line- OR lang-level failures), so a
  // caller that owns its own success messaging (e.g. MD single-file) can show a
  // completion toast WITHOUT contradicting the failure panel/error toasts.
  const runTranslation = async (performTranslation: PerformTranslation, sourceText: string, documentType?: "subtitle" | "markdown" | "generic"): Promise<boolean> => {
    // Scoped retry keeps the existing result on screen: the retry excludes the
    // already-successful langs, so clearing here would blank the preview with
    // nothing to repopulate it (tool-side previewLang only refreshes the previewed
    // lang if it re-runs). Fresh runs still start clean.
    if (!isScopedRetry()) setTranslatedText("");
    // Reset soft-failure state for this run — the UI Alert is driven by these.
    if (!isScopedRetry()) clearFailures();
    if (!sourceText.trim()) {
      message.warning(t("noSourceText"));
      return false;
    }

    // isTranslating 现在统一在 runTranslation 这一层管,validate 内部不再
    // 自行开关。Progress modal 在 validate 的 test ping 阶段也保持可见,体验连续。
    setIsTranslating(true);
    resetProgress();
    beginRun();
    // ⚠ 必须在这里清实时行,不能只靠下游 performTranslation 的语言循环 ——
    // isTranslating 一置真面板就挂载,而紧接着的 `await validate()` 是一次
    // 【真实网络探测】(macrotask,慢端点可达数秒),React 早已提交渲染:
    // 这段时间面板会带着【上一个文件】的译文当作本轮的实时输出展示。批量路径
    // (工具页的 handleMultipleTranslate)本来就在 validate 前清,两个入口必须
    // 对称,否则只有单文件路径复现,而它才是默认用法。
    clearLiveLines();
    glossarySnapshotRef.current = new Map();
    try {
      const isValid = await validate();
      if (!isValid) return false;
      if (isScopedRetry()) clearFailures();
      await performTranslation(sourceText, undefined, undefined, undefined, documentType);
      // 与三个工具的【批量】路径同一个钉(见 SubtitleTranslator 那处的长注释):
      // 单文件多语言里某个语种硬失败时,per-lang catch 吞掉错误后 progressPercent
      // 停在中途 —— 进度条据 percent<100 判为 STOPPED,对着一次用户【没有】取消
      // 的运行打「已停止 / 可从中断处继续」,而 zh 的完整文件其实已经下载了;
      // 同时 doneWithFailures 以 done 为前提,failed / lineFailures 两个信号被
      // 整个丢掉。批量路径当初补了钉,单文件路径漏了。
      //
      // 位置在 performTranslation 之后、不能挪进 finally:validate 不通过时
      // 上面已经 return,那条路径进度是 0,钉成 100% 就是纯撒谎。
      // 取消/离开不钉,理由同批量路径(DONE 态派生自 percent>=100,替一次主动
      // 喊停亮绿灯)。
      //
      // `p > 0 ? 100 : p` —— 光守 validate 那条路径【不够】:performTranslation
      // 自己也可能在发请求前失败（例如源字幕格式不支持）。只在进度已经
      // 推进时设为 100%，避免空跑显示 INCOMPLETE。
      // 函数式更新顺带避开闭包里的陈旧 progressPercent。
      if (!cancelRequestedRef.current && !disposedRef.current) setProgressPercent((p) => (p > 0 ? 100 : p));
      // disposed = 用户翻译中途导航离开:级联标记被工具层静默 continue 后
      // 这里会正常走到 —— 不挡的话调用方在用户已切去的页面上弹"成功"toast
      // (antd message 挂在应用根上,跨页面可见)。
      // 取消的 run 不算成功:调用方拿 true 去弹绿色成功 toast(MD 单文件),
      // 对着一次用户主动喊停报「完成」是撒谎。
      return !runHadFailuresRef.current && !disposedRef.current && !cancelRequestedRef.current;
    } finally {
      glossarySnapshotRef.current = null;
      finishRun();
      setIsTranslating(false);
    }
  };

  /**
   * 多文件批量路径(字幕 / Markdown):逐文件读 → performTranslation → 节流 1.5s,末尾汇总 toast。
   * 不经 runTranslation,但复位 / 记账 / 进度钉是同一套规则。曾在两个翻译器里各写一份。
   */
  const runBatchTranslation = async (performTranslation: PerformTranslation, files: File[], readFile: (file: File, onLoad: (text: string) => void, onError?: () => void) => void, noFileMessage: string): Promise<void> => {
    if (files.length === 0) {
      message.error(noFileMessage);
      return;
    }
    // 先筛再跑，而不是跑到一半 skip:进度分母、逐文件的 {current,total}、末尾的
    // 「已导出 (n/m)」全部跟着 pending 走,才会与用户实际拿到的文件数一致。
    const pending = planBatch(files);
    if (pending.length === 0) {
      clearFailures();
      return;
    }
    // validate 不自管 isTranslating,这里 try/finally 兜底,进度条在 test ping → 文件循环之间保持连续可见。
    setIsTranslating(true);
    // resetProgress 而非裸 setProgressPercent(0):progressInfo 的 {current,total} 不清,投影弹窗会在
    // 新一轮首行返回前(LLM 批次可达 20-60s)一直放映上一轮的最终计数和最后一句译文。
    resetProgress();
    beginRun();
    // 整批开跑前清掉实时行(单文件路径由 runTranslation 清),两个入口必须对称。
    clearLiveLines();
    failedFilesRef.current = 0;
    const failedFileNames: string[] = [];
    // 不走 runTranslation —— 失败状态在这里全清(不只 langs),计数才不会跨轮累加。
    if (!isScopedRetry()) clearFailures();
    try {
      if (!(await validate([...new Set(pending.flatMap(({ langs }) => langs))]))) return;
      if (isScopedRetry()) clearFailures();
      // A cancelled retry must keep the unfinished targets pending for the next retry.
      for (const { file, langs } of pending) {
        const completed = completedFileLangsRef.current.get(file);
        if (completed) for (const lang of langs) completed.delete(lang);
      }
      const stopped = () => disposedRef.current || cancelRequestedRef.current;
      for (let i = 0; i < pending.length && !stopped(); i++) {
        const { file, langs } = pending[i];
        const text = await new Promise<string | undefined>((resolve) => readFile(file, resolve, () => resolve(undefined)));
        if (stopped()) break;
        if (text === undefined) {
          noteFileFailure(file.name);
          failedFileNames.push(file.name);
          continue;
        }
        const task = { file, langs, failed: new Set<string>(), fileFailed: false };
        batchTaskRef.current = task;
        try {
          await performTranslation(text, file.name, i, pending.length);
          if (stopped()) break;
          for (const lang of langs) recordBatchTarget(lang);
        } catch (error) {
          if (stopped()) break;
          noteFileFailure(file.name, langs);
          failedFileNames.push(file.name);
          message.error(`${file.name}: ${describeError(error, tTranslation)}`, 10);
        } finally {
          if (task.failed.size > 0 || task.fileFailed) {
            failedFilesRef.current++;
            if (!failedFileNames.includes(file.name)) failedFileNames.push(file.name);
          }
          batchTaskRef.current = null;
        }
        if (i + 1 < pending.length) await delay(1500);
      }
      if (stopped()) {
        for (const lang of scopeTargetLangs(multiLanguageMode ? targetLanguages : [targetLanguage])) attemptedLangsRef.current.delete(lang);
        return;
      }
      // 非取消结束时把进度钉到 100%,与 runTranslation 的单文件钉【同一条规则】:批量里有文件在
      // 发请求前就失败(格式不支持 / 解码失败)时进度只走到 (成功/总数)*100,进度条会据
      // percent<100 判成「已停止」并丢掉 failed / lineFailures 两个信号。「进度动过才钉」:每个
      // 文件都没发过请求时 percent 恒为 0,无条件钉会显示 100% 的琥珀色 INCOMPLETE 而失败面板是空的。
      if (!cancelRequestedRef.current) setProgressPercent((p) => (p > 0 ? 100 : p));
      if (pending.length > 1) {
        setBatchSummary({
          totalFiles: pending.length,
          succeededFiles: Math.max(0, pending.length - failedFileNames.length),
          failedFiles: failedFileNames,
        });
      }
      // 只在有成功时汇总;行级软失败也算(provider 故障时文件是原文副本,绿色成功会跟失败面板对冲)。
      // 全失败:per-file 的错误 toast 已显示,不再叠加。
      const failed = failedFilesRef.current;
      const succeeded = pending.length - failed;
      if (failed === 0 && !runHadFailuresRef.current) message.success(tTranslation("translationExported"), 10);
      else if (succeeded > 0) message.warning(`${tTranslation("translationExported")} (${succeeded}/${pending.length})`, 10);
    } finally {
      finishRun();
      setIsTranslating(false);
    }
  };

  return {
    exportSettings,
    importSettings,
    translationMethod,
    setTranslationMethod,
    translationConfigs,
    getSelectedConfig,
    handleConfigChange,
    resetTranslationConfig,
    systemPrompt,
    setSystemPrompt,
    userPrompt,
    setUserPrompt,
    useCache,
    setUseCache,
    removeChars,
    setRemoveChars,
    translateBatch,
    runTranslation,
    runBatchTranslation,
    sourceLanguage,
    targetLanguage,
    targetLanguages,
    setTargetLanguages: handleTargetLanguagesChange,
    multiLanguageMode,
    setMultiLanguageMode: handleMultiLanguageModeChange,
    // 语言配置变更的版本号:工具层自己的派生产物(i18n 合并结果)靠它判断要不要作废。
    languageConfigVersion,
    translatedText,
    setTranslatedText,
    failedCount,
    failedLines,
    failedLangs,
    setFailedLangs,
    failedReason,
    clearFailures,
    markRunHadFailures,
    noteFileFailure,
    reportLangFailure,
    recordBatchTarget,
    runHadFailures,
    requestCancel,
    isCancelRequested,
    runCancelled,
    hadRunFailures,
    runRetry,
    isScopedRetry,
    getActiveTargetLangs,
    isDisposed,
    isTranslating,
    setIsTranslating,
    resetProgress,
    liveLinesStore,
    clearLiveLines,
    recordLiveLine,
    // markLiveLinesFailed 【不】导出:失败标记只有引擎回包这一个正确时机
    // (translateBatch 里那处),从外面驱动就又是一个「就标一行」的口子。
    apiSettingsOpen,
    setApiSettingsOpen,
    glossaryOpen,
    setGlossaryOpen,
    progressPercent,
    setProgressPercent,
    progressInfo,
    runContext,
    batchSummary,
    handleLanguageChange,
    handleSwapLanguages,
    retryCount,
    setRetryCount,
    requestTimeoutSec,
    setRequestTimeoutSec,
    relayBase,
    setRelayBase,
    validate,
    llmPresets,
    activeLlmPresetId,
    saveLlmPreset,
    loadLlmPreset,
    deleteLlmPreset,
    renameLlmPreset,
    updateLlmPreset,
    promptPresets,
    activePromptPresetId,
    savePromptPreset,
    loadPromptPreset,
    deletePromptPreset,
    renamePromptPreset,
    updatePromptPreset,
    glossaryEnabled,
    setGlossaryEnabled,
    glossaryPresets,
    activeGlossaryPresetId,
    setActiveGlossaryPresetId,
    activeGlossaryPreset,
    createGlossaryPreset,
    deleteGlossaryPreset,
    renameGlossaryPreset,
    updateGlossaryPreset,
    getGlossaryTerms,
  };
};

export default useTranslationState;
