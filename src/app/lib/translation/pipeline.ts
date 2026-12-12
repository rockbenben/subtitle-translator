// Platform-agnostic translation pipeline — the engine behind the web UI's
// useTranslationState hook AND any headless consumer (CLI, Node server).
//
// Everything React/browser is injected via PipelineDeps:
//   - cache:     key-value translation cache (browser: IndexedDB via
//                translationCache; CLI: a JSON file; absent: no caching)
//   - onProgress/onRateLimit: UI surfaces (progress bar, antd toast) or stderr
//   - signal:    external cancellation (user cancel button, Ctrl-C)
//   - shouldStop: provider-unmount guard (browser back/nav) — see the
//                disposedRef notes below; headless callers omit it
//   - getGlossaryTerms: run-scoped glossary snapshot lives with the caller
//
// Failures are RETURNED (PipelineOutcome.failures + raw lastError), never
// setState'd; error MESSAGE formatting (describeError + i18n) stays caller-side.
//
// Import discipline: submodules only — never the "@/app/lib/translation"
// barrel ("use client") or "@/app/utils" barrel (file-saver) — this file must
// load in Node.

import pLimit from "p-limit";
import pRetry from "p-retry";
import SparkMD5 from "spark-md5";
import type { RuntimeGlobals, TranslateTextParams, TranslationConfig, TranslationMethod } from "./types";
import { LLM_MODELS, deriveThinkingParams, findMethodLabel, getDefaultConfig } from "./registry";
import { InvalidTranslationResponseError, isGtxLegacyEndpoint } from "./services/shared";

const loadTranslationServices = async () => (await import("./services")).translationServices;
import { generateCacheKey, generateCacheSuffix } from "./cache";
import { cleanTranslatedText, ensurePromptInput, splitTextIntoChunks } from "./utils";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT } from "./config";
import { applyGlossaryToText, buildGlossaryPromptBlock, buildStrictGlossaryPromptBlock, filterTermsMatchingText, findGlossaryViolations, type GlossaryTerm } from "./glossary";
import { getRetryConfig, rateLimitGate, abortableSleep, isAuthError, DEFAULT_BATCH_SIZE, DEFAULT_RETRY_COUNT, DEFAULT_RETRY_TIMEOUT } from "./retry";
// 自托管的那几家（llm / translategemma / milmmt）跑在本地运行时上，超时的主导
// 原因不是网络/云服务，而是请求在单槽服务器上排队、或模型卡在复读循环，
// 所以给专门的提示而不是通用的“服务慢，换一个”。
// ⚠ 【直接用 URL_IS_PRIMARY_CRED，不另维一份名单】—— 这里曾经有个
// LOCAL_TIMEOUT_HINT_METHODS，与它逐字相等：“哪几家是自托管”就是同一件事，
// 两份名单分在两个文件里，下一个自托管 provider 志必只加一处，而漏掉这一
// 处只会让错误提示退化（静默）。预探测的选择规则见 docs/provider-maintenance.md。
import { URL_IS_PRIMARY_CRED } from "./registry";
import { extractTranslatedLinesWithNumbers, wrapTranslateTaggedLine, extractTaggedSingleLine, getStandaloneSubtitleIndex, extractStandaloneSubtitleLine, findAdjacentDuplicateSlots, buildContextPrompt, buildTaggedSubtitlePrompt, isBlankLine, prefillFromLineCache } from "./contextTranslation";
import { isAbortError, formatErrorWithCause } from "@/app/utils/errorUtils";

// Caps context window padding around a batch — without this, a large
// contextWindow would request hundreds of neighbor lines per batch and blow
// past the model's context limit on long inputs.
const MAX_CONTEXT_PADDING = 50;

// ─── Public contract ────────────────────────────────────────────────────────

/**
 * Key-value cache the pipeline reads/writes translations through. Shape matches
 * the browser's `translationCache` (indexedDBStorage) exactly — pass it
 * directly. A CLI passes a file-backed impl; omit for no caching.
 */
export interface PipelineCache {
  get(key: string): Promise<string | null>;
  getMany(keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PipelineDeps {
  onTiming?: (timing: TranslationTiming) => void;
  cache?: PipelineCache;
  /**
   * The single-request translate (cache lookup + service dispatch + cleanup).
   * Defaults to `translateCore` over `cache`. The web host injects
   * lib/translation's `useTranslation().translate` — that indirection is the
   * network seam its hook tests mock, so it must stay injectable, not be
   * hard-wired here. Headless callers (CLI) omit it and get translateCore.
   */
  translate?: (params: TranslateTextParams, onServiceUsage?: (usedService: boolean) => void) => Promise<string>;
  /** External cancellation (cancel button / Ctrl-C). The pipeline chains its own run controller off it. */
  signal?: AbortSignal;
  /**
   * Provider-unmount guard (browser back/nav mid-run). The web host's unmount
   * also aborts the live run controller, but callers without a run controller
   * (tools driving their own loop) historically relied on this flag alone —
   * keep honoring it at every liveness check. Headless callers omit it.
   */
  shouldStop?: () => boolean;
  onProgress?: (current: number, total: number) => void;
  /** One notice per 429 cooldown burst (rateLimitGate.trip returned true). */
  onRateLimit?: () => void;
  /** Run-scoped glossary snapshot (see the hook's glossarySnapshotRef). Absent = no glossary. */
  getGlossaryTerms?: (targetLang: string) => GlossaryTerm[];
  /**
   * True when an EARLIER pipeline call in the same logical run (multi-file /
   * multi-language loop) already hit a 429 — keeps the context path's
   * auto-retry breather long (10s) across per-file calls, matching the old
   * run-scoped rateLimitedThisRunRef semantics.
   */
  rateLimitedEarlier?: boolean;
}

// A line that still failed after retries. `line` is the 1-based PHYSICAL source
// line — callers pass a lineNumbers mapping (translateLines meta) whenever the
// array they translate is filtered/derived (subtitle cue text lines, md segments),
// so the failure modal points at a line the user can actually find; without a
// mapping it falls back to the array ordinal (correct only for full-line callers
// like md raw mode). Absent for units with no line position (JSONTranslator's key
// nodes — the modal falls back to sequential numbering). `lang` tags the target in
// multi-language runs where the same source line can fail under several targets;
// `file` tags the source file in multi-file batches, where failures accumulate
// across files under a single clearFailures.
export interface FailedLine {
  text: string;
  line?: number;
  lang?: string;
  file?: string;
  /**
   * 该行在返回的 `lines` 数组里的下标(不是物理行号,`line` 才是)。
   *
   * 存在的理由:软填的槽位装的是【未翻译的原文】,调用方的译后加工
   * (removeChars 等)绝不能碰它 —— 碰了就产出既非原文也非译文的东西,而
   * 界面和 CLI 都承诺了"失败的行已保留原文"。让调用方拿 `line` 去【反推】下标
   * 曾在两个工具里推错过（整份套用译后加工，把保留的原文也改了），
   * 所以由引擎直接给出,别再让每个调用方自己算。
   */
  index?: number;
}

// Failure-panel metadata for translateLines. lineNumbers[i] = 1-based physical
// source line of contentLines[i] — REQUIRED for correct failure locations when
// contentLines is a filtered/derived list (cue text lines, md segments); omitted,
// the ordinal fallback i+1 only holds for full-line arrays. fileName tags each
// failure with its source file so multi-file batches stay attributable.
export type TranslateBatchMeta = {
  /** Successful slots from this document's previous run, indexed before any batching. */
  completedLines?: readonly (string | undefined)[];
  lineNumbers?: number[];
  fileName?: string;
  /** Disable context batching while retaining the document type. Defaults to enabled when a type is supplied. */
  contextAware?: boolean;
  /** Validate provider replies before caching and validate cleaned values before write-back. */
  valuePolicy?: {
    /** Reject invalid source values before translating them. */
    validateSource?: (source: string) => void;
    validate: (source: string, translation: string) => void;
    clean: (translation: string) => string;
    /** Values accepted by different validation rules must use separate cache entries. */
    cacheScope?: string;
  };
  /**
   * 本批的实时结果 streamer —— 引擎每定稿一行就推一个事件,网页壳据此在整批
   * 返回【之前】逐行上屏。通过 meta 传入而非 PipelineDeps:它是「这一行的
   * 内容」这种【本批】信号,而依赖只听 onProgress / onRateLimit 这类【计数】
   * 信号(后者被每个文件、每个语种复用,塞进去会逼所有调用方构造它)。
   * CLI handler 不传 —— 缺省即整条实时链路是 no-op。
   *
   * ⚠ 只发【成功】的槽位。失败行统一由 PipelineOutcome.failures + 软填约定
   * 呈现在失败面板里,这里再发一份"原文副本"会让用户以为它译出来了。
   */
  onLineTranslated?: (result: LineTranslatedEvent) => void;
  /**
   * 【出参】调用方传一个空 Set,引擎把本次软填(保留原文)的槽位下标写进去。
   *
   * 为什么是出参而不是返回值:translateBatch 返回 string[],被多个工具页与测试直接消费;而调用方【必须】知道哪些槽位装的是原文 —— 译后加工
   * (removeChars)碰了它们就产出既非原文也非译文的东西,而界面同屏正说着
   * "失败的行已保留原文"。Set 出参既不改返回形状,也不引入"必须紧接着读某个
   * ref"的时序耦合。CLI 侧走 cliFormat 的 softFilledIndices(同一份语义)。
   */
  collectSoftFilled?: Set<number>;
};

/**
 * 一行定稿的实时事件 —— 引擎逐行发出,消费方(网页壳)立即上屏。
 *
 * ⚠ `index` 恒为【contentLines 里的下标】(0-based),与 FailedLine.index 同一
 * 空间 —— 网页壳正是靠这一点把 outcome.failures 的 index 对回已上屏的行。
 * chunk 路径内部按【非空行】下标 k 走,发射前必须经 sourceIdx[k] 换回来;
 * 直接发 k 会在含空行的文件里指向别人家的行(空行数就是偏移量)。
 *
 * ⚠ `line`(物理源行号)【必须】带上,不能以"消费方手里有 meta.lineNumbers、
 * 让它自己映射"为由省掉 —— 消费方并不会真的去映射:实时面板于是打 contentLines
 * 序数,正下方失败面板打真实行号,两者同样式并排,用户照着面板跳过去落在别处。
 * 同一份数据的两种坐标同屏
 * 出现,就得由【发出方】统一,不能指望每个消费方各自记得换算。
 */
export interface LineTranslatedEvent {
  /** Index of the source line within this batch's contentLines (0-based). */
  index: number;
  /** Physical source line number (meta.lineNumbers), same value as FailedLine.line. */
  line?: number;
  /** The original source text of the line (pristine — not the flattened wire form). */
  original: string;
  /** The final translation (after glossary enforcement / newline flattening). */
  translation: string;
}

export type PipelineRuntimeConfig = TranslationConfig & {
  translationMethod: string;
  targetLanguage: string;
  sourceLanguage: string;
  useCache?: boolean;
  fullText?: string; // Complete text for ${fullText} variable
  /** Per-line retry budget + per-request timeout (seconds) — the hook's user settings. */
  retryCount?: number;
  requestTimeoutSec?: number;
  /**
   * User's own relay origin (empty = built-in). Same tier as retryCount/
   * requestTimeoutSec — a GLOBAL user setting injected by the hook, not part
   * of any provider's TranslationConfig. Unlike those two it IS forwarded to
   * services (it decides the URL), so it's in optionalFields below.
   */
  relayBase?: string;
  // Internal: set ONLY by enforceGlossaryOnLine's one-shot retry. Replaces the
  // standard per-request glossary block with the STRICT variant listing just
  // the violated terms. Never forwarded to services (not in optionalFields).
  strictGlossaryTerms?: GlossaryTerm[];
  /**
   * 【单元互相独立,必须逐单元往返】—— JSON 值这类调用方设置(经
   * buildRuntimeConfig 的 independent 选项)。它必须压住【两条】批处理路径:
   * chunk(靠 chunkSize:undefined)与 LLM 上下文 marker 批(靠本字段)。
   *
   * 为什么要有这个字段而不是只剥 chunkSize:上下文分支排在 chunkSize 分支
   * 【之前】,只剥 chunkSize 对 LLM provider 完全无效 —— independent 曾经就是
   * 这样一个名不副实的开关,JSON 值被 20 个一组塞进 marker 请求,回显守卫把
   * 合法译文判成回显清空,一次编号错位丢 20 个值。名字承诺逐值,就得真逐值。
   * 不在 optionalFields 里,不会发到服务端。
   */
  independent?: boolean;
};

/**
 * 批量路径的 runtime config 组装 —— 网页壳(useTranslationState translateBatch)
 * 与 CLI 壳(scripts/cli.ts buildConfig)共用。
 *
 * 它【是】PipelineRuntimeConfig 的唯一组装线：单行/批量路径都不得手拼 config。
 * 手拼的后果是全局旋钮（如 delayTime）在某条路径上静默失效 —— 同一个 provider，
 * 字幕/Markdown 有节流而 JSON 满速打。新增全局旋钮时漏接【必然】编译失败
 * （RuntimeGlobals 全键必填），不再靠人记得。
 *
 * independent:调用方的翻译单元互相独立且必须逐单元往返(JSON 值 —— 内嵌换行
 * 是值的一部分)时置 true。它压住【两条】批处理路径:这里剥掉 chunkSize 挡住
 * chunk,再由 runTranslateLines 的 `!config.independent` 挡住 LLM 上下文 marker
 * 批(那条分支排在 chunkSize 之前,只剥 chunkSize 对 LLM 完全无效)。chunk 路径的
 * 换行扁平化 + join/split 对齐对连续文档是可接受降级,对独立单元是【静默数据
 * 损坏】(错位后每个值拿到别人的译文)。剥离规则收在组装线这一处 —— 网页壳与
 * CLI 壳(cli.ts buildConfig)同一份,别在调用方手写 `chunkSize: undefined`。
 *
 * 编译期的「别漏旋钮」保证来自 RuntimeGlobals 的全键必填,不是本函数;本函数
 * 唯一固化的不变量是 globals 盖在 config 之上的【次序】。
 *
 * 合并次序即优先级:globals 盖过 config(网页端 effectiveSystemPrompt 压过
 * config 里可能残存的 prompt,与收敛前的字面量逐位一致)。globals 用普通展开、
 * 不过滤 undefined:present-but-undefined 的键在 pipeline 的 optionalFields
 * 检查(!== undefined)下等价于缺席,而 config 里可能被它遮蔽的同名键
 * (prompt/relayBase)要么必然有值(网页端),要么已被 migrateConfig 剥掉
 * (CLI 端 defaults-key-only 合并),两边行为都与收敛前逐位相同。
 */
export const buildRuntimeConfig = (opts: { translationMethod: string; targetLanguage: string; sourceLanguage: string; useCache: boolean; config: TranslationConfig; globals: RuntimeGlobals; independent?: boolean }): PipelineRuntimeConfig => ({
  translationMethod: opts.translationMethod,
  targetLanguage: opts.targetLanguage,
  sourceLanguage: opts.sourceLanguage,
  useCache: opts.useCache,
  ...opts.config,
  // 两条批处理路径都要压住:chunk 靠 chunkSize:undefined(分叉判据是
  // `chunkSize === undefined`,present-but-undefined 即可),LLM 上下文
  // marker 批靠 independent 字段本身 —— 详见 PipelineRuntimeConfig.independent。
  ...(opts.independent ? { chunkSize: undefined, independent: true } : null),
  ...opts.globals,
});

/**
 * 把一个来路不明的配置值收成【正整数】—— 并发数、循环步长都用它(名字不叫
 * concurrency 正因为并非每个调用点都是并发:contextWindow 是步长兼
 * `new Array()` 尺寸)。
 *
 * Math.floor 不可省:小数会让 p-limit 直接抛 TypeError、让 `new Array(20.5)`
 * 抛 RangeError。UI 那侧的入口已经用 precision={0} 关掉了,这里守的是【绕开
 * UI 的三条】:localStorage 里的历史脏值、导入的设置文件与 LLM preset
 * (sanitizeSettings 只清洗前者、不碰已落盘的值)、以及 CLI 的 -s。
 * Math.max(…, 1) 兜住 0 / 负数 / NaN。
 */
export const positiveInt = (value: unknown, fallback: number): number => Math.max(Math.floor(Number(value) || fallback), 1);

/**
 * 失败记录的【物理行号】。有 lineNumbers 就用它;没有时只在【连续文档】上回落
 * 到序数 —— 那里 contentLines 就是整行数组,i+1 恰好【是】行号。
 *
 * independent(JSON 值这类独立单元)一律留空:序数不是行号,pretty-print 的
 * JSON 里第 847 个值大概在 800 多行、但永远不等于 847 —— `line` 这个字段的
 * 契约就是【物理行号】,往里塞序数就是让下游对着它撒谎。
 *
 * 单元序数没有丢,它在 FailedLine.index 里。两个消费方各自决定怎么呈现:
 * CLI 把标签切成「items #」(cli.ts 的 report),网页失败面板经 posOf 回落到
 * index+1 当定位用(TranslateFailurePanel,那里记着这个取舍)。
 * 也就是说:引擎只负责【不编造】,呈现口径由壳自己挑。
 */
const failureLine = (config: PipelineRuntimeConfig, meta: TranslateBatchMeta | undefined, index: number): number | undefined => meta?.lineNumbers?.[index] ?? (config.independent ? undefined : index + 1);

export interface PipelineOutcome {
  lines: string[];
  /** Lines still failed after all retry layers (soft-filled with source in `lines`). */
  failures: FailedLine[];
  /** Representative RAW error from the last real soft-failure — format caller-side (describeError). */
  lastError?: unknown;
  /** True when any request this call (or `rateLimitedEarlier`) hit a 429. */
  rateLimited: boolean;
}

export interface TranslationTiming {
  fileName?: string;
  targetLanguage: string;
  provider: string;
  /** null means the server chooses the model; undefined means the service exposes no model setting. */
  model?: string | null;
  elapsedMs: number;
  /** False when the pipeline reused local data without calling the translation service. */
  usedService?: boolean;
  status: "completed" | "incomplete" | "failed" | "cancelled";
}

// ─── Internal run context ───────────────────────────────────────────────────

type RunCtx = {
  cache?: PipelineCache;
  /** Resolved from deps.translate, else translateCore over deps.cache. */
  translate: (params: TranslateTextParams) => Promise<string>;
  /** 本轮会话 id —— 声明了 sessionHeader 的 provider 会把它放进对应请求头。 */
  sessionId: string;
  /** THIS run's abort controller — auth cascade target, chained from deps.signal. */
  run?: AbortController;
  shouldStop: () => boolean;
  onProgress?: (current: number, total: number) => void;
  onRateLimit?: () => void;
  getGlossaryTerms: (targetLang: string) => GlossaryTerm[];
  /** Live per-line stream (batch-level, from TranslateBatchMeta.onLineTranslated). */
  emitLine?: (result: LineTranslatedEvent) => void;
  noteError: (error: unknown) => void;
  noteRateLimited: () => void;
  wasRateLimited: () => boolean;
};

/**
 * 每轮会话 id。优先 `crypto.randomUUID`（Node 19+ / 浏览器**安全上下文**都有），
 * 退回随机串 —— 明文 http 自部署时 `crypto.randomUUID` 是 undefined，不兜住就是
 * 整个翻译流程抛 "crypto.randomUUID is not a function"，为一个小字段崩掉主流程不划算。
 */
const newSessionId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Chain an internal run controller off the external signal; returns cleanup. */const chainSignal = (run: AbortController, external?: AbortSignal): (() => void) => {
  if (!external) return () => {};
  if (external.aborted) {
    run.abort();
    return () => {};
  }
  const onAbort = () => run.abort();
  external.addEventListener("abort", onAbort, { once: true });
  return () => external.removeEventListener("abort", onAbort);
};

// ─── Core single-request translate (was lib/translation/index.ts translateText) ──

// Skip translation if text has no translatable characters
const HAS_TRANSLATABLE_CONTENT = /[a-zA-Z\p{L}]/u;
const needsTranslation = (text: string, source: string, target: string): boolean => HAS_TRANSLATABLE_CONTENT.test(text) && source !== target;

// Services whose responses HTML-encode characters (Google NMT backends) —
// the only ones whose output should be entity-unescaped. See translateCore.
const HTML_ENCODING_METHODS: ReadonlySet<string> = new Set(["gtxFreeAPI", "google"]);

/**
 * Translate text using the specified method. Throws on error to allow retry
 * logic to work properly. Cache injected — absent = no read/write.
 */
export const translateCore = async (params: TranslateTextParams, cache?: PipelineCache, onServiceUsage?: (usedService: boolean) => void): Promise<string> => {
  const { text, cacheSuffix, translationMethod, targetLanguage, sourceLanguage, useCache = true } = params;

  if (!needsTranslation(text, sourceLanguage, targetLanguage)) {
    onServiceUsage?.(false);
    return text;
  }

  // Check cache
  const cacheKey = useCache && cache ? generateCacheKey(text, cacheSuffix) : undefined;
  if (cacheKey && cache) {
    const cachedTranslation = await cache.get(cacheKey);
    if (cachedTranslation) {
      onServiceUsage?.(false);
      return cachedTranslation;
    }
  }

  // Get translation service
  const service = (await loadTranslationServices())[translationMethod];
  if (!service) {
    throw new Error(`Unsupported translation method: ${translationMethod}`);
  }

  onServiceUsage?.(true);
  const translatedText = await service(params);

  if (!translatedText) {
    throw new InvalidTranslationResponseError(`No translation result received for method: ${translationMethod}`);
  }

  // HTML-entity unescape ONLY for Google's NMT-backed services — they encode
  // apostrophes/brackets in their responses. Other providers (LLMs, DeepL)
  // return faithfully escaped content; unescaping it engine-wide changed
  // document semantics (&lt;div&gt; in an HTML-escaped doc became a real tag)
  // and cached the corrupted form.
  const cleanedText = HTML_ENCODING_METHODS.has(translationMethod) ? cleanTranslatedText(translatedText) : translatedText;
  // Fire-and-forget cache write — failures swallowed in the cache impl, and the
  // same key is next read only after the retry interval, so the write has time
  // to settle. Awaiting each write would park the translation loop behind IDB.
  if (cacheKey && cache) {
    void cache.set(cacheKey, cleanedText);
  }

  return cleanedText;
};

// ─── Single-line engine ─────────────────────────────────────────────────────

const applyGlossary = (ctx: RunCtx, text: string, targetLang: string): string => applyGlossaryToText(text, ctx.getGlossaryTerms(targetLang));

// Retry translation with config - throws on failure (no fallback to original text)
//
// `ctx.run` is the abort controller of the run THIS call belongs to, captured
// by the caller when its run starts — reading a live ref here instead opened
// the ghost-task hole: p-limit never cancels queued tasks, so after an auth
// abort the dead run's queued tasks would dequeue under the NEXT run's fresh
// controller, pass the liveness check, fire real API requests for the
// discarded run, and on re-hitting the auth error abort the HEALTHY new run
// (which then exported blank lines with a success toast).
const translateSingle = async (
  text: string,
  cacheSuffix: string,
  config: PipelineRuntimeConfig,
  ctx: RunCtx,
  fullText?: string,
  taggedSubtitle?: "initial" | "glossary",
  validateValue?: NonNullable<TranslateBatchMeta["valuePolicy"]>["validate"],
): Promise<string> => {
  const run = ctx.run;
  // Check if already aborted (e.g., by auth error in another concurrent request).
  // shouldStop:provider 已卸载(浏览器后退)—— 这里是所有翻译路径(含
  // 自带循环的工具,它们不经 translateLines 且常无 run controller)
  // 的咽喉,据此拒绝继续发请求。"Translation aborted" 走既有级联中止链路
  // (isCascadedAbort → 各工具静默)。
  if (ctx.shouldStop() || run?.signal.aborted) {
    throw new Error("Translation aborted");
  }

  // Check the original line: the letters in the protocol tags must not make
  // punctuation-only or ASS placeholder-only lines translatable.
  if (taggedSubtitle && !needsTranslation(text, config.sourceLanguage, config.targetLanguage)) return text;

  const subtitleIndex = taggedSubtitle ? getStandaloneSubtitleIndex(text) : 0;
  const taggedCache = taggedSubtitle && config.useCache !== false ? ctx.cache : undefined;
  const taggedCacheKey = taggedCache && generateCacheKey(text, cacheSuffix);
  if (taggedCache && taggedCacheKey) {
    const cached = await taggedCache.get(taggedCacheKey);
    if (ctx.shouldStop() || run?.signal.aborted) throw new Error("Translation aborted");
    if (cached !== null) {
      const extracted = extractStandaloneSubtitleLine(cached, subtitleIndex);
      if (extracted) return extracted;
      await taggedCache.delete(taggedCacheKey);
    }
  }

  const valueCache = !taggedSubtitle && validateValue && config.useCache !== false && needsTranslation(text, config.sourceLanguage, config.targetLanguage)
    ? ctx.cache : undefined;
  const valueCacheKey = valueCache && generateCacheKey(text, cacheSuffix);
  if (valueCache && valueCacheKey) {
    const cached = await valueCache.get(valueCacheKey);
    if (ctx.shouldStop() || run?.signal.aborted) throw new Error("Translation aborted");
    if (cached !== null) {
      try {
        validateValue?.(text, cached);
        return cached;
      } catch {
        await valueCache.delete(valueCacheKey);
      }
    }
  }

  const retryCount = config.retryCount ?? DEFAULT_RETRY_COUNT;
  const requestTimeoutSec = config.requestTimeoutSec ?? DEFAULT_RETRY_TIMEOUT;
  const retryConfig = getRetryConfig(config.translationMethod, { retryCount });
  const timeoutMs = requestTimeoutSec * 1000;

  // Create per-request abort controller with timeout
  // Links to this RUN's abort controller and auto-cleans up
  const createTimeoutController = () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    // If the run's controller aborts, also abort this request
    const onAbort = () => controller.abort();
    run?.signal.addEventListener("abort", onAbort, { once: true });

    return {
      controller,
      cleanup: () => {
        clearTimeout(timeoutId);
        run?.signal.removeEventListener("abort", onAbort);
      },
    };
  };

  // Build translate params - pick defined optional fields from config.
  // reasoningEffort is derived per-call from the thinkingEffort record
  // (listed models default to Off; custom models on thinking-capable providers default to Auto).
  // satisfies:每个名字必须真是 TranslateTextParams 的键,改名/删字段时这里编译失败,不再是第三份手抄清单。
  const optionalFields = ["useCache", "apiKey", "region", "url", "model", "folderId", "temperature", "maxTokens", "systemPrompt", "userPrompt", "sendSystemPrompt", "useRelay", "relayBase", "domains"] as const satisfies readonly (keyof TranslateTextParams)[];
  const extras: Record<string, unknown> = {};
  const configRecord = config as unknown as Record<string, unknown>;
  for (const key of optionalFields) {
    if (configRecord[key] !== undefined) {
      extras[key] = configRecord[key];
    }
  }
  if (taggedSubtitle) extras.userPrompt = buildTaggedSubtitlePrompt(config.userPrompt ?? DEFAULT_USER_PROMPT);
  // Single-point gate: deriveThinkingParams normalizes listed models (2-state:
  // Off/effort, so absence/"off"/"auto" → undefined) and passes through
  // custom models on thinking-capable providers (3-state: default "auto",
  // explicit "off", or effort). Services handle wire disable/omit accordingly.
  const effort = deriveThinkingParams(config.translationMethod, config);
  if (effort) extras.reasoningEffort = effort;
  if (fullText !== undefined) extras.fullText = fullText;
  // 本轮会话 id 随每个请求一起走（provider 侧只在声明了 sessionHeader 时才发出去）。
  extras.sessionId = ctx.sessionId;

  // Per-request glossary composition. The wire prompt carries ONLY the terms
  // this text actually contains — a 500-term glossary must not ride along on
  // (and dilute) every request. Cache stays correct without a per-request
  // suffix: the block is a deterministic function of {text, full term set},
  // and the cache key already covers both (text via generateCacheKey, full
  // set via the caller's cacheSuffix).
  // Travels as its own field, NOT appended to systemPrompt: system heads the
  // provider's cache prefix, so a per-request block there broke prefix caching
  // for every LLM provider (subtitle-translator#53). The service inserts it on
  // the dynamic side of the user message, after the static prefix.
  if (LLM_MODELS.includes(config.translationMethod)) {
    if (config.strictGlossaryTerms?.length) {
      extras.glossaryBlock = buildStrictGlossaryPromptBlock(config.strictGlossaryTerms);
    } else {
      const matched = filterTermsMatchingText(ctx.getGlossaryTerms(config.targetLanguage), text);
      if (matched.length > 0) extras.glossaryBlock = buildGlossaryPromptBlock(matched);
    }
  } else if (config.translationMethod === "qwenMt") {
    // Qwen-MT: native terminology intervention instead of a prompt block.
    const matched = filterTermsMatchingText(ctx.getGlossaryTerms(config.targetLanguage), text);
    if (matched.length > 0) extras.glossaryTerms = matched.map((t) => ({ source: t.source.trim(), target: t.target.trim() }));
  }

  const translateParams: TranslateTextParams = {
    text: taggedSubtitle ? wrapTranslateTaggedLine(text, subtitleIndex) : text,
    cacheSuffix,
    translationMethod: config.translationMethod,
    targetLanguage: config.targetLanguage,
    sourceLanguage: config.sourceLanguage,
    ...extras,
    // Validated paths own their cache: translateCore caches raw provider output before validation/extraction.
    ...(taggedSubtitle || validateValue ? { useCache: false } : undefined),
  } as TranslateTextParams;

  // 实际发出的尝试次数(≠ retryCount 上限)。非重试类错误(401/403、CORS、
  // max_tokens…)只试一次就停 —— 日志必须说【真实次数】:写死上限会让
  // 「快停正常工作」和「快停被改坏、真重试了 N 次」打印得一模一样,
  // 排查凭据/限流问题时还会误导成"用坏 key 打了 3 次"。
  let attemptsMade = 0;
  // Format and transport failures draw from the same retry budget. Glossary
  // correction already has a usable result to fall back to on a format error.
  let formatFailures = 0;
  const maxFormatFailures = taggedSubtitle === "glossary" ? 1 : 2;
  const shouldRetry = ({ error }: { error: unknown }) => formatFailures < maxFormatFailures && (retryConfig.shouldRetry?.({ error }) ?? true);
  try {
    return await pRetry(
      async () => {
        attemptsMade++;
        // Check abort before each attempt — against THIS run's controller
        // (a retry interval can span a run boundary).
        // shouldStop:重试间隔(可达 30s)可能跨越 provider 卸载,而自带循环
        // 工具的调用常无 run controller 可被卸载时 abort。
        if (ctx.shouldStop() || run?.signal.aborted) {
          throw new Error("Translation aborted");
        }

        // 共享 429 冷却闸:该服务正被限流时,所有并发行在【发请求前】统一
        // 等冷却结束,而不是各自按 pRetry 独立节奏继续轰炸(重试羊群会让
        // 限流永不解除,直到每行烧光重试预算软失败)。等待先于超时计时器
        // 创建 —— 闸内等待不占用请求超时额度。中途 abort 抛
        // "Translation aborted",走既有级联中止链路。
        await rateLimitGate.wait(config.translationMethod, run?.signal);

        const { controller, cleanup } = createTimeoutController();

        let result: string;
        try {
          result = await ctx.translate({ ...translateParams, signal: controller.signal });
        } catch (error) {
          cleanup();
          if (taggedSubtitle && error instanceof InvalidTranslationResponseError) formatFailures++;

          // Local-model timeout → attach a method-specific hint via the
          // explicit errorHintKey channel (describeError honors it). Gate on a
          // GENUINE per-request timeout: a run-signal abort (auth cascade /
          // unmount) also surfaces as an AbortError on the in-flight fetch, but
          // run.signal.aborted is set then — that's not a slow-model timeout, so
          // exclude it. Set before the rethrow so the soft-fail catch upstream
          // (noteError → describeError) localizes the right guidance.
          if (isAbortError(error) && !run?.signal.aborted && URL_IS_PRIMARY_CRED.has(config.translationMethod)) {
            (error as { errorHintKey?: string }).errorHintKey = "translationTimeoutLocal";
          }

          // Auth error → abort all concurrent requests OF THIS RUN. Aborting
          // a live ref instead would let a ghost task from a dead run kill
          // a healthy successor run.
          if (isAuthError(error)) run?.abort();
          // 429 → 触发该服务的全局冷却(尊重服务器 Retry-After,否则
          // 1s→2s→…→60s 升级)。trip 仅在【开启】一轮冷却时返回 true
          // (同一波并发 429 只第一个生效),据此通知一次降速(onRateLimit)——
          // 用户能看出"为什么变慢了",而不是面对一个静默卡住的进度条。
          if ((error as { status?: number })?.status === 429) {
            // Mark the run rate-limited (even within-burst dups that don't
            // start a cooldown) so the post-pass auto-retry keeps its long
            // breather only when the provider actually throttled us.
            ctx.noteRateLimited();
            const startedCooldown = rateLimitGate.trip(config.translationMethod, (error as { retryAfterMs?: number }).retryAfterMs);
            if (startedCooldown) {
              ctx.onRateLimit?.();
            }
          }
          throw error;
        }
        cleanup();
        if (!taggedSubtitle) {
          if (validateValue) {
            try {
              validateValue(text, result);
            } catch (error) {
              formatFailures++;
              throw error;
            }
            if (valueCache && valueCacheKey) void valueCache.set(valueCacheKey, result);
          }
          return result;
        }

        const extracted = extractStandaloneSubtitleLine(result, subtitleIndex);
        if (!extracted) {
          formatFailures++;
          throw new Error(`Invalid subtitle translation: expected exactly one non-empty ${wrapTranslateTaggedLine("…", subtitleIndex)} block.`);
        }
        if (taggedCache && taggedCacheKey) void taggedCache.set(taggedCacheKey, result);
        return extracted;
      },
      {
        ...retryConfig,
        shouldRetry,
        // 取消/级联中止要能穿透 pRetry 的退避 sleep(gtx 最长 60s):不接 signal,
        // 取消后这一行还要睡满剩余退避才轮到入口守卫抛出。p-retry 会在 signal
        // abort 时直接 reject 整个重试链。
        signal: run?.signal,
        onFailedAttempt: ({ error, attemptNumber, retriesLeft }) => {
          const textPreview = text.length > 30 ? `${text.substring(0, 30)}...` : text;
          // retriesLeft 是【预算】,不是承诺:不可重试的错误(401/403、CORS 提示、
          // max_tokens…)当场就停。说清哪一种,否则"还剩 3 次"后面直接终结,
          // 读日志的人会以为重试链断了。
          const willRetry = retriesLeft > 0 && shouldRetry({ error });
          console.warn(`Translation attempt ${attemptNumber} failed for "${textPreview}": ${(error as Error).message}` + (willRetry ? ` (${retriesLeft} retries left)` : " (not retryable — giving up)"));
        },
      },
    );
  } catch (error) {
    // run 已中止(用户取消 / auth 级联)时,把各种形态的中止(fetch 的
    // AbortError、pRetry 退避里被 signal.reason 打醒)规范成级联标记 ——
    // 自带循环的工具的节点 catch 只认 isCascadedAbort,不规范的话一次取消
    // 会被它记成一堆"节点失败"。
    // ⚠ auth 错误例外:第一个触发 abort 的正是它自己,得原样放行让 UI 说清原因
    // (pRetry 的 shouldRetry(auth)=false 会在任何 signal 检查之前 throw 原错误,
    // 所以它一定以原始形态到达这里)。
    if (run?.signal.aborted && !isAuthError(error)) throw new Error("Translation aborted");
    const textPreview = text.length > 30 ? `${text.substring(0, 30)}...` : text;
    // 文本带 cause 链(Node/CLI 需要它:console 打 Error 只给 [Error: x]),
    // 同时把【活的 Error 对象】一并传出去 —— 浏览器 devtools 靠它才有可展开的
    // 堆栈,以及引擎挂上去的 .status / .retryAfterMs / .errorHintKey。只留字符串
    // 的话,429(带 Retry-After)、422(拒绝 thinking 参数)、500 在控制台里
    // 长得一模一样,排查时无从下手。
    // ⚠ retryCount 是【重试】次数,总尝试上限 = retryCount + 1(pRetry 的
    // `retries` 语义)。旧文案直接印 retryCount 当"尝试次数",两个方向都报错了数:
    // 401 只试 1 次却说 3 次,可重试的 500 试了 4 次也说 3 次。
    const maxAttempts = retryCount + 1;
    console.error(`Translation failed after ${attemptsMade} of max ${maxAttempts} attempt(s)${attemptsMade < maxAttempts ? " (stopped early — not retryable)" : ""} for: "${textPreview}": ${formatErrorWithCause(error)}`, error);
    throw error; // No fallback to original text - fail explicitly
  }
};

class GlossaryValueValidationError extends Error {
  constructor(readonly translation: string, cause: unknown) {
    super("Invalid glossary correction", { cause });
  }
}

// 上下文营救与其他格式的单行术语重译共用这一入口(#68):请求必须
// 保持批处理的 [TRANSLATE_n] 标记数据格式 —— 平文本单行(祈使句、感叹词这类
// 短句)在模型眼里像一句聊天,常换来对话体回复("I don't see any SRT file
// content...")并被整段当作译文写进字幕。这里沿用与批请求相同的包装与上下文
// 提示词,并只认标记提取:无标记的闲聊一律丢弃(空串 → 调用方的缺口/软填/
// 重试机制接管),绝不当作译文入库。
const translateTaggedSingleLineRetry = async (
  sourceLine: string,
  cacheSuffix: string,
  config: PipelineRuntimeConfig,
  ctx: RunCtx,
  documentType: "subtitle" | "markdown" | "generic" = "subtitle",
  fullText?: string,
  validate?: NonNullable<TranslateBatchMeta["valuePolicy"]>["validate"],
): Promise<string> => {
  // The exact request text this retry goes out as — also the cache key's text
  // half (translateCore keys on params.text + cacheSuffix), needed below to
  // purge the entry a discarded reply left behind.
  const taggedRequest = wrapTranslateTaggedLine(sourceLine);
  // Validated corrections own their cache, including entries written before
  // validation was added. A rejected old entry must become a miss in this run.
  const validatedCache = validate && config.useCache !== false ? ctx.cache : undefined;
  const cacheKey = validatedCache && generateCacheKey(taggedRequest, cacheSuffix);
  if (validatedCache && cacheKey) {
    const cached = await validatedCache.get(cacheKey);
    if (ctx.shouldStop() || ctx.run?.signal.aborted) throw new Error("Translation aborted");
    if (cached !== null) {
      const extracted = extractTaggedSingleLine(cached, sourceLine);
      if (extracted) {
        try {
          validate?.(sourceLine, extracted);
          return extracted;
        } catch {
          // Discard the cached correction and request a replacement.
        }
      }
      await validatedCache.delete(cacheKey);
    }
  }

  const raw = await translateSingle(
    taggedRequest,
    cacheSuffix,
    {
      ...config,
      ...(validate ? { useCache: false } : undefined),
      // 与上下文批请求同一形状:构造出的提示词保留字面 ${content} 占位符 ——
      // 标记块(params.text)由服务层最后插入(getAIModelPromptParts)。
      userPrompt: buildContextPrompt(config.userPrompt ?? DEFAULT_USER_PROMPT, 1, documentType),
    },
    ctx,
    fullText,
  );
  const extracted = extractTaggedSingleLine(raw || "", sourceLine);
  if (validate && extracted) {
    try {
      validate(sourceLine, extracted);
    } catch (error) {
      throw new GlossaryValueValidationError(extracted, error);
    }
    if (validatedCache && cacheKey) void validatedCache.set(cacheKey, raw);
  }
  // 丢弃的闲聊回复【必须】从缓存里清掉(#68 review)。translateCore 在提取之前
  // 就把服务原始输出写进了缓存 —— 每个 200 都是它的"成功",提取发生在这之后的
  // 调用方。不清的话下一次重试同一句时(重跑、下一层缺口重试、术语重译)会直接
  // 读回这条坏回复:零请求、同样提取失败、同样软填,用户看到的是"重跑多少次都
  // 翻不出这一行",只能手动清 IndexedDB / 删缓存文件。与批级 hasRealGap、
  // chunk 路径 mismatch 的既有纪律一致:凡是"响应拿回来了但不可用"都要清缓存。
  //
  // 只在确实启用缓存时清(useCache:false 的运行根本没写这条,别去误删上一轮
  // 带缓存运行留下的条目)。
  if (!validate && !extracted && config.useCache !== false && ctx.cache) {
    await ctx.cache.delete(generateCacheKey(taggedRequest, cacheSuffix));
  }
  return extracted;
};

// 错译校验 + 一次定向重试(仅 LLM)。Leak-through 只能修「漏翻」(术语原文
// 残留);当源行含术语、而 leak-through 后的译文里仍没有指定译法时,模型把
// 术语译成了别的词 —— 用只列违规术语的 STRICT 块单行重译一次,二者取违规
// 更少的(平手保留首译:它来自带上下文的批次请求)。MT 直接返回 leak-through
// 结果(同请求重发只会得到同样的输出;qwenMt 的防错译靠原生 terms)。
const enforceGlossaryOnLine = async (sourceLine: string, rawTranslated: string, cacheSuffix: string, config: PipelineRuntimeConfig, ctx: RunCtx, fullText?: string, taggedSubtitle = false, validate?: NonNullable<TranslateBatchMeta["valuePolicy"]>["validate"]): Promise<string> => {
  const first = applyGlossary(ctx, rawTranslated ?? "", config.targetLanguage);
  if (!LLM_MODELS.includes(config.translationMethod)) return first;
  const terms = ctx.getGlossaryTerms(config.targetLanguage);
  if (terms.length === 0) return first;
  const violations = findGlossaryViolations(sourceLine, first, terms);
  if (violations.length === 0) return first;
  let retried: string;
  let rejected: GlossaryValueValidationError | undefined;
  try {
    // 重试键按违规集哈希分流:不能与首次请求同键(否则缓存只会重放刚才的
    // 违规响应),不同违规集(首译输出非确定)也不互相串。
    const retrySuffix = `${cacheSuffix}_gv${SparkMD5.hash(JSON.stringify(violations.map((v) => [v.source, v.target])))}`;
    const strictConfig = { ...config, strictGlossaryTerms: violations };
    retried = taggedSubtitle
      ? await translateSingle(sourceLine, `${retrySuffix}_standalone`, strictConfig, ctx, fullText, "glossary")
      : await translateTaggedSingleLineRetry(sourceLine, retrySuffix, strictConfig, ctx, "subtitle", fullText, validate);
  } catch (error) {
    // auth 【必须向上抛】,这是本文件的既定约定(grep `isAuthError(` 可见其余抛出点)。
    // 吞掉它会把错误的【身份】弄丢:后续批次全部短路成 `Translation aborted`,而工具层
    // 对它是 `if (isCascadedAbort) continue` ——静默。结果是过期的 key 配上开着的术语表,
    // 用户点翻译得到零输出、零 toast、零失败面板,完全不知道 key 已经失效
    // (WAF/CDN 返回 403 也同形)。
    if (isAuthError(error)) throw error;
    // 其余(网络抖动 / 级联中止)不拖垮已成功的首译。
    if (!(error instanceof GlossaryValueValidationError)) return first;
    rejected = error;
    retried = error.translation;
  }
  // 无标记回复已被提取层丢弃(空串)，保留首译。
  if (!retried) return first;
  const second = applyGlossary(ctx, retried, config.targetLanguage);
  if (findGlossaryViolations(sourceLine, second, terms).length >= violations.length) return first;
  // Preserve the failure if this correction would have been chosen, without
  // failing a good first translation for an unused candidate.
  if (rejected) throw rejected.cause;
  return second;
};

// translateSingle + leak-through + 错译重试的单行复合入口 —— 各批量路径共用,
// 避免各调用点漏掉 enforcement。
// 【没有】对应的公开单行 API:曾经有过(hook 以 translateSingleWithGlossary
// 暴露给 JSONTranslator 的自带循环),它把并发、节流、进度、失败收集全部还给
// 调用方,调用方于是长成第二个 pipeline 并且真的漂移过(delayTime)。自带循环
// 的工具一律「收集 → translateLines → 回写」,别再开单行口子。
const translateSingleWithGlossary = async (text: string, cacheSuffix: string, config: PipelineRuntimeConfig, ctx: RunCtx, fullText?: string, taggedSubtitle = false, valuePolicy?: TranslateBatchMeta["valuePolicy"]): Promise<string> => {
  valuePolicy?.validateSource?.(text);
  const raw = await translateSingle(text, cacheSuffix, config, ctx, fullText, taggedSubtitle ? "initial" : undefined, valuePolicy?.validate);
  const withGlossary = await enforceGlossaryOnLine(text, raw ?? "", cacheSuffix, config, ctx, fullText, taggedSubtitle, valuePolicy?.validate);
  const final = valuePolicy ? valuePolicy.clean(withGlossary) : withGlossary;
  if (valuePolicy && final !== raw) valuePolicy.validate(text, final);
  return final;
};

/** deps.translate wins; otherwise the built-in cache-aware translateCore. */
const resolveTranslate =
  (deps: PipelineDeps, onServiceUsage?: (usedService: boolean) => void) =>
  async (params: TranslateTextParams): Promise<string> => {
    if (!deps.translate) return translateCore(params, deps.cache, onServiceUsage);
    if (!onServiceUsage) return deps.translate(params);
    let reported = false;
    try {
      return await deps.translate(params, (usedService) => {
        reported = true;
        onServiceUsage(usedService);
      });
    } finally {
      // Older injected translators provide no provenance, so keep their results eligible for history.
      if (!reported) onServiceUsage(true);
    }
  };

// ─── Context-aware batch translation ────────────────────────────────────────

const restoreMarkdownWhitespace = (source: string, translated: string): string =>
  isBlankLine(source) ? source : source.match(/^[ \t]*/)![0] + translated.trim() + source.match(/[ \t]*$/)![0];

const translateWithContext = async (
  contentLines: string[],
  runtimeConfig: PipelineRuntimeConfig,
  cacheSuffix: string,
  ctx: RunCtx,
  documentType: "subtitle" | "markdown" | "generic" = "subtitle",
  fullText?: string,
  meta?: TranslateBatchMeta,
): Promise<{ lines: string[]; failures: FailedLine[] }> => {
  // This run's controller, captured ONCE — every liveness check below must
  // use it, never a live ref (see translateSingle's ghost-task note: a queued
  // task from a dead run must not resurrect under the next run's controller).
  const run = ctx.run;
  const cache = runtimeConfig.useCache !== false ? ctx.cache : undefined;
  const contextNamespace = documentType === "subtitle" ? "subtitleContextV2" : documentType === "markdown" ? "markdownContextV2" : "genericContextV1";
  const buildBatchPrompt = (size: number) => buildContextPrompt(runtimeConfig.userPrompt ?? DEFAULT_USER_PROMPT, size, documentType);
  // A legacy marked key contained only the base template and request text, so
  // Markdown batches and even literal JSON values could share it. Scope all
  // document-specific reads, writes and evictions to the actual generated template.
  const markedRequestSuffix = (prompt: string) => `${cacheSuffix}_${contextNamespace}_${SparkMD5.hash(JSON.stringify(prompt))}`;
  const singleLineRequestSuffix = markedRequestSuffix(buildBatchPrompt(1));
  const updateProgress = ctx.onProgress ?? (() => {});
  // Clamp to >= 1: `|| 20` only catches 0/null/undefined, not negatives.
  // A negative contextWindow (from corrupted localStorage or bad migration)
  // would make the main loop `i += -5` → infinite loop.
  // 保底 1 在【最外层】:先 min 到行数、再保底,空文件时窗口仍是 1。反过来写
  // (先保底再 min)会在 contentLines 为空时得到步长 0 —— 循环虽不会进入,但
  // 步长为 0 是个不该存在的状态。
  const initialContextWindow = Math.max(1, Math.min(positiveInt(runtimeConfig.contextWindow, 20), contentLines.length));
  // Keep partial successes for a resume of the same document and window.
  // Identical dialogue at two positions can have different translations.
  const finalizedLineSuffix = cache
    ? `${singleLineRequestSuffix}_lines_${SparkMD5.hash(JSON.stringify([initialContextWindow, contentLines]))}`
    : cacheSuffix;
  const finalizedLineKey = (text: string, index: number) => generateCacheKey(text, `${finalizedLineSuffix}_${index}`);
  const translatedLines = new Array(contentLines.length);
  const MAX_CONTEXT_RETRIES = 2; // Maximum times to reduce context window

  // Blank source lines (markdown paragraph separators in raw mode, ASS
  // tag-only lines stripped to "", invisible-unicode-only lines like ZWSP
  // separators) are not translation targets — pre-fill them with themselves
  // so they never count as missing. Without this, every batch containing one
  // returns "incomplete" forever: the gap-retry chain loops futilely and
  // every run pays the 10s auto-retry penalty. isBlankLine (not bare trim)
  // keeps this definition in lockstep with the extraction's blankSource.
  // Slot-state convention from here on: `undefined` = not yet translated /
  // failed (the retry machinery keys on it), any string (incl. "") = done.
  for (let i = 0; i < contentLines.length; i++) {
    const completed = meta?.completedLines?.[i];
    if (completed !== undefined) translatedLines[i] = completed;
    else if (isBlankLine(contentLines[i])) translatedLines[i] = contentLines[i];
  }

  // Cross-run skip: pre-fill lines that already succeeded in a previous run
  // (per-line cache below) so "再来一次" only re-translates the still-failed
  // lines instead of re-rolling whole batches whose batch-cache was purged
  // after a partial failure (issue#44 purge). Write-once inside the helper.
  if (cache) {
    await prefillFromLineCache(
      contentLines,
      translatedLines,
      (texts, indices) => cache.getMany(texts.map((text, i) => finalizedLineKey(text, indices[i]))),
    );
  }

  // 实时流:此刻【已经定稿】的槽位(上一轮缓存命中的行)一次性补发 —— 它们
  // 永远到不了下面的模型调用点,不在这里发的话续跑一份翻过的文件会是:进度条
  // 一路走到 100%,实时面板从头到尾停在「等待第一行译文…」。全命中时
  // translateSingleBatch 更是整批 early-return,一个事件都不会有。
  // (空行也在已定稿之列,由 emitLine 接缝统一挡掉。)
  if (ctx.emitLine) {
    for (let i = 0; i < contentLines.length; i++) {
      if (translatedLines[i] !== undefined) ctx.emitLine({ index: i, original: contentLines[i], translation: translatedLines[i] });
    }
  }

  const translateSingleBatch = async (batchStart: number, batchEnd: number, contextWindow: number): Promise<boolean> => {
    // Every target slot already decided (pre-filled from cache or an earlier
    // batch) → skip the model call entirely; sending it would re-translate
    // already-good lines and burn tokens for a result the write-once guard
    // would discard anyway.
    let hasPending = false;
    for (let k = batchStart; k < batchEnd; k++) {
      if (translatedLines[k] === undefined) {
        hasPending = true;
        break;
      }
    }
    if (!hasPending) return true;

    const contextPadding = Math.min(MAX_CONTEXT_PADDING, Math.max(1, Math.floor(contextWindow / 2)));
    const contextStart = Math.max(0, batchStart - contextPadding);
    const contextEnd = Math.min(contentLines.length, batchEnd + contextPadding);
    const contextLines = contentLines.slice(contextStart, contextEnd);
    const targetStartIndex = batchStart - contextStart;
    const targetEndIndex = batchEnd - contextStart;

    const contextWithMarkers = contextLines
      .map((line, index) => {
        if (index >= targetStartIndex && index < targetEndIndex) {
          return `[TRANSLATE_${index - targetStartIndex}]${line}[/TRANSLATE_${index - targetStartIndex}]`;
        }
        return `[CONTEXT]${line}[/CONTEXT]`;
      })
      .join("\n");

    const userPrompt = buildBatchPrompt(batchEnd - batchStart);
    const requestCacheSuffix = markedRequestSuffix(userPrompt);
    try {
      const result = await translateSingle(
        contextWithMarkers,
        requestCacheSuffix,
        {
          ...runtimeConfig,
          // The built prompt retains the literal ${content} placeholder — the
          // marker block (params.text) is inserted LAST by getAIModelPromptParts's
          // function-form replacement, after all template variables resolved.
          userPrompt,
        },
        ctx,
        fullText,
      );

      // sourceLines slice lets the extraction's merge guard tell real gaps from
      // blank-source slots (which legitimately come back empty).
      const batchSources = contentLines.slice(batchStart, batchEnd);
      // Pass the full context window (target slice + ±padding) so the echo guard
      // can catch a TRANSLATE slot that copied a forward-[CONTEXT] source line
      // verbatim (the NHK 红白 ≈+9 misalignment), not just within-batch echoes.
      const translatedBatch = extractTranslatedLinesWithNumbers(result || "", batchEnd - batchStart, batchSources, contextLines);

      // 「相邻同译」修复(subtitle-translator#44 的残余形态:合并且补齐下一槽,
      // 块数正确、无缺口,提取层守卫全部放行)。检测只当【触发器】,裁决交给
      // 【独立单行复译】—— 单行请求里合并物理上不可能;合法同译(不同源文
      // 恰好译成同一句)复译后结果不变,内容一字不动。误报的最坏代价是几个
      // 多余请求,永远不是丢内容(上次撤销的包含检测错就错在启发式直接清槽)。
      // 串行 + delayTime 节流,同 chunk 逐行营救的既有纪律:模型刚在这段内容上
      // 出了怪,满并发轰回去是错误的反射。复译为空/失败 → 置 "" 落进下方既有的
      // 缺口机制(软填/降窗重试);批级缓存先清,否则重试从缓存重放同一个坏响应。
      // 只修【未定稿】的槽(write-once):已预填的槽提交时本来就会被丢弃。
      const dupSlots = findAdjacentDuplicateSlots(translatedBatch, batchSources).filter((j) => translatedLines[batchStart + j] === undefined);
      if (dupSlots.length > 0) {
        ctx.noteError(
          new Error(
            `adjacent duplicate translations at lines ${dupSlots.map((j) => batchStart + j + 1).join(", ")} (sources differ) — the model likely merged lines; re-translating each independently.`,
          ),
        );
        if (cache) await cache.delete(generateCacheKey(contextWithMarkers, requestCacheSuffix));
        for (let d = 0; d < dupSlots.length; d++) {
          const j = dupSlots[d];
          if (run?.signal.aborted) throw new Error("Translation aborted");
          try {
            // 带标记重试(#68):无标记的闲聊回复在提取层就被丢弃,这里拿到
            // 的要么是可装配的译文,要么是空串(→ 下方缺口机制)。
            const one = await translateTaggedSingleLineRetry(batchSources[j], singleLineRequestSuffix, runtimeConfig, ctx, documentType, fullText);
            // 提取保留正文换行,字幕装配时再处理;空/缺失 → "" 落进缺口机制。
            translatedBatch[j] = one && one.trim() ? one : "";
          } catch (err) {
            if (isAuthError(err)) throw err;
            ctx.noteError(err);
            translatedBatch[j] = "";
          }
          if (d < dupSlots.length - 1) await abortableSleep(runtimeConfig.delayTime || 200, run?.signal);
        }
      }

      // A response that failed extraction anywhere is useless to replay, but
      // the cache layer already stored it (every 200 is a "success" there —
      // extraction happens later, here). Purge it so retries with the same
      // batch text (always, for ≤window whole-file batches) and future runs
      // of the same file reach the live service instead of replaying the bad
      // response forever — without this, one marker-dropped reply makes a
      // short file permanently untranslatable until the cache is cleared.
      const hasRealGap = translatedBatch.some((r, j) => r === "" && !isBlankLine(batchSources[j]));
      if (hasRealGap && cache) {
        await cache.delete(generateCacheKey(contextWithMarkers, requestCacheSuffix));
      }
      for (let j = 0; j < translatedBatch.length; j++) {
        // `!== ""` not truthiness — a line legitimately translated to "0" must
        // count as done. `=== undefined` write-once guard: never overwrite a
        // decided slot (notably pre-filled blank-source lines, which a model
        // may hallucinate content for).
        if (batchStart + j < contentLines.length && translatedBatch[j] !== "" && translatedLines[batchStart + j] === undefined) {
          // Glossary enforcement on SUCCESSFUL translations only: leak-through
          // + mistranslation check with one strict single-line retry. Failed
          // slots get soft-filled with the raw source later (see "Final
          // soft-fail"), so a fully-failed line stays the untouched original
          // instead of a half-localized mix like "斯派克, hi".
          const enforced = await enforceGlossaryOnLine(batchSources[j], translatedBatch[j], singleLineRequestSuffix, runtimeConfig, ctx, fullText);
          const finalized = documentType === "markdown" ? restoreMarkdownWhitespace(batchSources[j], enforced) : enforced;
          translatedLines[batchStart + j] = finalized;
          // 实时流:这一槽立刻可见,不等整批请求全部回来。
          ctx.emitLine?.({ index: batchStart + j, original: batchSources[j], translation: finalized });
          // Cache the finalized line separately so it survives a batch purge.
          if (cache) void cache.set(finalizedLineKey(batchSources[j], batchStart + j), finalized);
        }
      }

      // Reflect partial progress as soon as the batch returns, so the bar doesn't
      // sit at 0% for the full duration of each 50-line LLM call.
      const doneSoFar = translatedLines.filter((x) => x !== undefined).length;
      if (doneSoFar > 0) updateProgress(doneSoFar, contentLines.length);

      return !translatedLines.slice(batchStart, batchEnd).includes(undefined);
    } catch (error) {
      if (isAuthError(error)) throw error;
      // Real soft-failure (non-auth) — keep the raw reason so the failure
      // panel can show WHY (caller formats via describeError).
      ctx.noteError(error);
      console.warn(`Batch ${batchStart + 1}-${batchEnd} translation error: ${formatErrorWithCause(error)}`, error);
      return false;
    }
  };

  // Iterative batch translation with context window reduction (replaces recursion)
  const translateBatchWindow = async (batchStart: number, batchEnd: number, contextWindow: number): Promise<boolean> => {
    const success = await translateSingleBatch(batchStart, batchEnd, contextWindow);
    if (success) return true;

    // Halve context window + retry only the still-empty index clusters (not
    // the whole sub-range) — saves tokens and prevents LLM non-determinism
    // from overwriting already-successful lines with slightly different output.
    let currentWindow = contextWindow;
    for (let attempt = 0; attempt < MAX_CONTEXT_RETRIES && currentWindow > 5; attempt++) {
      currentWindow = Math.max(5, Math.floor(currentWindow / 2));

      const missing: number[] = [];
      for (let k = batchStart; k < batchEnd; k++) {
        if (translatedLines[k] === undefined) missing.push(k);
      }
      if (missing.length === 0) return true;

      const gapClusters = clusterAscendingIndices(missing);
      console.warn(`Batch ${batchStart + 1}-${batchEnd} incomplete (${missing.length} line(s) missing in ${gapClusters.length} gap(s)); reducing window to ${currentWindow}`);

      for (const [gs, ge] of gapClusters) {
        if (run?.signal.aborted) return false;
        await translateSingleBatch(gs, ge, currentWindow);
      }

      if (!translatedLines.slice(batchStart, batchEnd).includes(undefined)) return true;
    }

    return false;
  };

  // Helper: group contiguous failed indices into [start, end) clusters
  // (capped so a total blowout doesn't retry as one mega-batch). Reused
  // below by the batch-level fallback and the post-pass auto-retry.
  //
  // BRIDGING: indices separated only by decided-blank lines (pre-filled
  // blank-source slots) count as contiguous. Without this, the merge guard's
  // walk-back discard (sentence fragments around a stripped ASS tag-only
  // line) produces a NON-contiguous failed set {k, k+2} that would retry as
  // two isolated single-target batches — where the guard is structurally
  // inert (its loop needs a following target slot), so a re-merged response
  // would be committed verbatim and the #44 duplication ships after all.
  // Bridged clusters retry the whole sentence in ONE batch (the blank slots
  // ride along as targets; their pre-filled slots are write-once protected),
  // letting the guard re-detect a merge in the retry response.
  const RETRY_MAX_CLUSTER_SIZE = 10;
  const RETRY_CONTEXT_WINDOW = 6; // ±3 neighbor lines wrapped as [CONTEXT]
  const clusterAscendingIndices = (sortedIndices: number[]): Array<[number, number]> => {
    if (sortedIndices.length === 0) return [];
    const allBlankBetween = (from: number, to: number): boolean => {
      for (let k = from; k < to; k++) if (!isBlankLine(contentLines[k])) return false;
      return true;
    };
    const out: Array<[number, number]> = [];
    let s = sortedIndices[0];
    let e = sortedIndices[0];
    for (let k = 1; k < sortedIndices.length; k++) {
      const idx = sortedIndices[k];
      if ((idx === e + 1 || allBlankBetween(e + 1, idx)) && idx - s + 1 <= RETRY_MAX_CLUSTER_SIZE) {
        e = idx;
      } else {
        out.push([s, e + 1]);
        s = idx;
        e = idx;
      }
    }
    out.push([s, e + 1]);
    return out;
  };

  // Helper: retry any still-empty slots in [rangeStart, rangeEnd) by
  // clustering them and feeding each cluster through translateSingleBatch
  // with a small context window. Keeps LLM coherence on fallback and
  // shares the ±3 neighbor context across cluster members — much cheaper
  // than the old line-by-line-without-context fallback.
  const clusterRetryFailures = async (rangeStart: number, rangeEnd: number): Promise<void> => {
    const failed: number[] = [];
    for (let i = rangeStart; i < rangeEnd; i++) {
      if (translatedLines[i] === undefined) failed.push(i);
    }
    if (failed.length === 0) return;

    // Circuit breaker: when the provider is wholesale-down (quota-exhausted
    // 429, sustained outage), every cluster fails identically — without a
    // breaker,整份文件的每个簇都会烧完一轮注定失败的重试,再把海量补打请求
    // 砸向一个已经限流的 API,最后才轮到 soft-fill。Three
    // consecutive clusters with ZERO newly-filled slots = systemic failure,
    // bail and let the soft-fill surface the failure panel. A breaker can't
    // misfire on healthy-but-spotty runs: any cluster that fills even one
    // slot resets the strike count.
    const BREAKER_CONSECUTIVE_DRY = 3;
    let consecutiveDry = 0;
    // Indexed loop, NOT slice().filter(): translatedLines is sparse and
    // filter/some skip holes — the exact trap that made the auto-retry gate
    // dead code. Indexed reads see holes as undefined.
    const countUndefined = (from: number, to: number): number => {
      let n = 0;
      for (let i = from; i < to; i++) if (translatedLines[i] === undefined) n++;
      return n;
    };

    for (const [cStart, cEnd] of clusterAscendingIndices(failed)) {
      if (run?.signal.aborted) return;
      const undefinedBefore = countUndefined(cStart, cEnd);
      try {
        await translateSingleBatch(cStart, cEnd, RETRY_CONTEXT_WINDOW);
      } catch (err) {
        if (isAuthError(err)) throw err;
        // non-auth failures leave slots empty; final soft-fill handles them
      }
      const undefinedAfter = countUndefined(cStart, cEnd);
      consecutiveDry = undefinedAfter < undefinedBefore ? 0 : consecutiveDry + 1;
      if (consecutiveDry >= BREAKER_CONSECUTIVE_DRY) {
        console.warn(`Cluster retry circuit breaker: ${consecutiveDry} consecutive clusters filled nothing — provider looks down, skipping remaining retries`);
        return;
      }
      updateProgress(translatedLines.filter((x) => x !== undefined).length, contentLines.length);
    }
  };

  // Show progress immediately so users see the modal is alive (一次 LLM 批请求
  // 可能跑很久才回到循环里更新进度)。On a
  // cache-heavy re-run, the blank pre-fill + per-line cache prefill have
  // already decided most slots — surface that at once so the bar jumps to
  // near-complete instead of sitting at ~0% through the prefill + first
  // batch (which read as "stuck" even though the work is basically done).
  // Floor at 0.5 so a cold run with nothing prefilled still shows movement.
  const prefilledDone = translatedLines.filter((x) => x !== undefined).length;
  updateProgress(prefilledDone > 0 ? prefilledDone : 0.5, contentLines.length);

  // Main loop: run batches in parallel with user-configurable concurrency.
  // Context mode uses `contextBatchSize` — each task sends ~contextWindow
  // lines to the LLM in a single heavy request, so we cap hard. Non-context
  // line-by-line mode uses the separate `batchSize` (see translateLines)
  // which is safe to run higher since each request is a single short
  // prompt. Defaults per provider:
  //   - Cloud LLMs (claude, gemini, openai-compat, ...): 3 — 刻意压在主流云
  //     provider 的并发上限以下（各家配额随厂商调价变化，不在这里誊数）。
  //     免费档真撞 429 由 pRetry + 自动重试兜。
  //   - Custom LLM (Ollama local): 1 — Ollama runs inference single-threaded
  //     by default, >1 concurrent would queue on the server and requestTimeoutSec
  //     would fire on queued requests before they run.
  // Power users with proper paid tiers can raise contextBatchSize in
  // Advanced Settings for faster throughput.
  //
  // Rate-limit safety: pRetry already treats 429 as retryable with backoff,
  // auth errors cascade through the run controller's abort() to stop peers
  // immediately. Each task operates on a disjoint [batchStart, batchEnd)
  // slice of translatedLines — no write contention.
  const batchConcurrency = positiveInt(runtimeConfig.contextBatchSize, 3);
  const batchLimit = pLimit(batchConcurrency);
  const interBatchDelay = runtimeConfig.delayTime ?? 0;

  const batchTasks: Promise<void>[] = [];
  for (let i = 0; i < contentLines.length; i += initialContextWindow) {
    const batchStart = i;
    const batchEnd = Math.min(i + initialContextWindow, contentLines.length);

    batchTasks.push(
      batchLimit(async () => {
        if (run?.signal.aborted) return;
        // translateBatchWindow handles context-window halving internally with
        // cluster-aware gap retry. If it still returns false, the post-pass
        // auto-retry (below, after Promise.all) handles it with a 10s
        // breather — the only layer that actually gives rate-limited
        // providers time to reset. translateSingleBatch catches all
        // non-auth errors and returns false, so the only exception that
        // escapes here is isAuthError, which we rethrow so Promise.all
        // rejects and peer tasks abort via the shared signal.
        if (meta?.completedLines) await clusterRetryFailures(batchStart, batchEnd);
        else await translateBatchWindow(batchStart, batchEnd, initialContextWindow);
        // Small gap AFTER each batch — helps severely rate-limited providers.
        // pLimit already throttles concurrency; this adds an optional per-slot
        // pause when users configure delayTime.
        if (interBatchDelay > 0 && !run?.signal.aborted) {
          await abortableSleep(interBatchDelay, run?.signal);
        }
      }),
    );
  }
  await Promise.all(batchTasks);

  // ─── Auto-retry pass ────────────────────────────────────────────────
  // After the main pass (batches + halved-context retry), any slot still
  // empty most likely hit a rate-limit window or a transient service
  // hiccup — not something pRetry's sub-7s backoff would recover. Wait
  // 10s to let rate-limit counters reset / the service stabilize, then
  // retry via the same cluster helper over the entire range.
  // MUST be includes(), not some(): translatedLines is a sparse array — failed
  // slots are HOLES (never assigned), and some()/filter()/map() skip holes
  // entirely, so `some((x) => x === undefined)` is false in every possible
  // state and the whole auto-retry layer becomes dead code. includes() treats
  // holes as undefined (same idiom as the batch-completeness checks above).
  if (translatedLines.includes(undefined) && !run?.signal.aborted) {
    // Adaptive breather. The flat 10s here used to freeze EVERY re-run that
    // still had a couple residual failures at ~99% — even when nothing was
    // rate-limited (the common "再试一次 feels slow despite cache" case). Only
    // a real 429 this run needs the long cool-off so the provider's counter
    // resets; transient blips (5xx / network) recover after a short pause.
    // The shared rateLimitGate already enforces the actual per-request 429
    // cooldown independently of this breather.
    const autoRetryDelayMs = ctx.wasRateLimited() ? 10000 : 1500;
    console.warn(`Auto-retry remaining failed lines after ${autoRetryDelayMs}ms with clustered small-context retry...`);
    await abortableSleep(autoRetryDelayMs, run?.signal);
    try {
      await clusterRetryFailures(0, contentLines.length);
    } catch (err) {
      if (isAuthError(err)) throw err;
      // Non-auth: leave remaining failures for the final soft-fill.
    }
  }

  // Run 已被中止(导航离开的 unmount abort;auth 级联在 Promise.all 处就已
  // reject,到不了这里):不做软填 —— 软填出的「大半是原文」数组会被工具层
  // 当正常结果装配、下载、报成功。规范成级联标记,工具层 isCascadedAbort 静默。
  if (ctx.shouldStop() || run?.signal.aborted) throw new Error("Translation aborted");

  // ─── Final soft-fail ────────────────────────────────────────────────
  // Slots still empty after auto-retry get filled with the original text
  // so the output is usable. Only non-whitespace originals count as real
  // failures — empty/whitespace-only lines (common in subtitle spacing,
  // markdown blank lines) weren't meaningful translations in the first
  // place, so flagging them as failures would just confuse the UI.
  const failedLinesList: FailedLine[] = [];
  for (let i = 0; i < translatedLines.length; i++) {
    if (translatedLines[i] === undefined) {
      const original = contentLines[i];
      translatedLines[i] = original;
      // line = real 1-based source position (meta.lineNumbers maps slot i back to
      // the physical line when contentLines is filtered/derived, else ordinal);
      // lang lets the panel tag which target this line failed under in batch runs.
      if (original && original.trim()) failedLinesList.push({ text: original, line: failureLine(runtimeConfig, meta, i), index: i, lang: runtimeConfig.targetLanguage, file: meta?.fileName });
    }
  }

  // Every slot is filled now (soft-fill above), so the run is complete — pin
  // progress to 100% like the line-by-line path does. Without this, a run
  // with any soft-failed line ends below 100% and the completion modal's
  // DONE state (gated on percent >= 100) would never show.
  updateProgress(contentLines.length, contentLines.length);

  return { lines: translatedLines, failures: failedLinesList };
};

// ─── Batch entry (was the hook's translateBatch) ────────────────────────────

/**
 * Translate a document's lines end-to-end: context-aware LLM batching, or
 * line-by-line concurrency, or chunked whole-text MT — chosen exactly like the
 * web UI does. Returns the translated lines plus failure metadata; never
 * throws for per-line soft failures (only for auth errors / cancellation).
 */
export const translateLines = async (
  contentLines: string[],
  config: PipelineRuntimeConfig,
  deps: PipelineDeps,
  documentType?: "subtitle" | "markdown" | "generic",
  meta?: TranslateBatchMeta,
): Promise<PipelineOutcome> => {
  const startedAt = performance.now();
  let usedService = false;
  const recordServiceUsage = deps.onTiming ? (used: boolean) => { usedService ||= used; } : undefined;
  let outcome: PipelineOutcome | undefined;
  try {
    outcome = await runTranslateLines(contentLines, config, deps, documentType, meta, recordServiceUsage);
  } finally {
    if (deps.onTiming && contentLines.length) {
      const elapsedMs = performance.now() - startedAt;
      const method = config.translationMethod;
      const model = URL_IS_PRIMARY_CRED.has(method)
        ? config.model?.trim() || null
        : config.model || getDefaultConfig(method)?.model;
      deps.onTiming({
        fileName: meta?.fileName,
        targetLanguage: config.targetLanguage,
        provider: findMethodLabel(method),
        model,
        elapsedMs,
        usedService,
        status: deps.signal?.aborted || deps.shouldStop?.()
          ? "cancelled"
          : !outcome
            ? "failed"
            : outcome.failures.length > 0
              ? "incomplete"
              : "completed",
      });
    }
  }
  // meta.collectSoftFilled 的填充【只在这里】。内层有五个 return 点,指望每个都
  // 记得填就是迟早漏一个;而这个字段漏填的后果是调用方拿到空 Set → 把软填槽位
  // 当成译好的 → removeChars 去删未翻译的原文。
  // (此前这个字段只有 React 侧的 translateBatch 包装层在填,类型注释却写着
  //  "引擎把下标写进去" —— 直接坐在 translateLines 上的 CLI handler 照着类型用
  //  就会拿到空 Set。接口不能撒谎。)
  if (meta?.collectSoftFilled) {
    for (const f of outcome.failures) if (f.index !== undefined) meta.collectSoftFilled.add(f.index);
  }
  return outcome;
};

const runTranslateLines = async (
  contentLines: string[],
  config: PipelineRuntimeConfig,
  deps: PipelineDeps,
  documentType?: "subtitle" | "markdown" | "generic",
  meta?: TranslateBatchMeta,
  onServiceUsage?: (usedService: boolean) => void,
): Promise<PipelineOutcome> => {
  const state = { lastError: undefined as unknown, rateLimited: deps.rateLimitedEarlier ?? false };
  const failures: FailedLine[] = [];

  if (!contentLines.length) return { lines: [], failures, lastError: state.lastError, rateLimited: state.rateLimited };

  // This run's abort controller — chained from the external signal; auth
  // errors trip it internally (see translateSingle). Captured per call so
  // queued p-limit tasks from a dead run can't resurrect under a successor
  // run's controller (ghost-task hole).
  const runController = new AbortController();
  const unchain = chainSignal(runController, deps.signal);

  const ctx: RunCtx = {
    cache: deps.cache,
    translate: resolveTranslate(deps, onServiceUsage),
    run: runController,
    // 本轮会话 id：**在这里生成一次**，本轮所有请求共用（见 types.ts 里 sessionId 的注释）。
    // 生成点选在这里而不是各请求处，是因为"会话"的边界就是一次 runTranslateLines ——
    // 同一个文件/同一次点击的上下文批与逐行请求本来就属于同一轮对话，上游的 routing 与
    // prompt caching 正是按这个粒度命中。
    sessionId: newSessionId(),
    shouldStop: deps.shouldStop ?? (() => false),
    onProgress: deps.onProgress,
    onRateLimit: deps.onRateLimit,
    // 实时流的【唯一接缝】—— 两件横切的事都在这里做一遍,不在四个发射点各写
    // 一遍(发射点还会增加:现在是行路径 / 上下文批 / 上下文缓存补发 / chunk
    // 块,漏一个的症状都只在特定文件上才看得见):
    //   ① 空行不上屏 —— 它们是原样穿过的占位,发出去就是一排空行夹在译文里。
    //   ② 补上物理行号 —— 发射点手里只有批内下标;`meta.lineNumbers` 只有这
    //      一层有。缺了它面板就只能打序数,和失败面板的行号对不上(见
    //      LineTranslatedEvent 的注释)。
    emitLine: meta?.onLineTranslated ? (event) => void (isBlankLine(event.original) || meta.onLineTranslated!({ ...event, line: event.line ?? failureLine(config, meta, event.index) })) : undefined,
    getGlossaryTerms: deps.getGlossaryTerms ?? (() => []),
    noteError: (error) => {
      state.lastError = error;
    },
    noteRateLimited: () => {
      state.rateLimited = true;
    },
    wasRateLimited: () => state.rateLimited,
  };

  // Effective prompts: empty/whitespace input falls back to defaults — same
  // trim-fallback the hook applies before building its runtime config.
  const systemPrompt = config.systemPrompt?.trim() ? config.systemPrompt : DEFAULT_SYSTEM_PROMPT;
  const baseUserPrompt = config.userPrompt?.trim() ? config.userPrompt : DEFAULT_USER_PROMPT;
  const isLlm = LLM_MODELS.includes(config.translationMethod);
  const isLlmSubtitle = isLlm && documentType === "subtitle";
  const contextBatch = documentType && meta?.contextAware !== false && !config.independent && isLlm && contentLines.length > 1;
  const taggedSubtitle = isLlmSubtitle && !contextBatch;
  // Cache lookups and service calls use the same effective input-bearing template.
  const userPrompt = isLlm ? ensurePromptInput(baseUserPrompt, Boolean(isLlmSubtitle || contextBatch)) : baseUserPrompt;
  const runtimeConfig: PipelineRuntimeConfig = { ...config, systemPrompt, userPrompt };

  // floor:同 batchConcurrency —— p-limit 对非整数并发直接抛 TypeError。
  const concurrency = positiveInt(config.batchSize, DEFAULT_BATCH_SIZE);
  const baseDelay = config.delayTime || 200;
  const limit = pLimit(concurrency);
  const cache = runtimeConfig.useCache !== false ? deps.cache : undefined;

  try {
    // ${fullText} explicitly opts into the complete document. The context
    // switch controls automatic batching and neighbor markers only.
    const fullText = userPrompt.includes("${fullText}") ? contentLines.join("\n") : undefined;

    const cacheSuffix = generateCacheSuffix({
      sourceLanguage: config.sourceLanguage,
      targetLanguage: config.targetLanguage,
      translationMethod: config.translationMethod,
      config,
      systemPrompt,
      userPrompt,
      fullText: config.useCache === false ? undefined : fullText,
      // Full term set for the target language — the per-request filtered
      // block is a pure function of {text, this set}, so hashing the set
      // keeps the key deterministic while the wire prompt varies per line.
      glossaryTerms: ctx.getGlossaryTerms(config.targetLanguage),
    });
    // Context-aware translation with LLM. Glossary is applied per-line inside
    // translateWithContext (success-only), so no blanket pass here.
    // ⚠ independent 一票否决:上下文批把多个单元拼进一个 marker 请求,对
    // 「必须逐单元往返」的调用方(JSON 值)是静默数据损坏。这条判据【必须】
    // 排在 documentType 之前的位置生效 —— 它比下面的 chunkSize 分支早,
    // 所以只剥 chunkSize 压不住它(见 PipelineRuntimeConfig.independent)。
    if (contextBatch) {
      const result = await translateWithContext(contentLines, runtimeConfig, cacheSuffix, ctx, documentType, fullText, meta);
      failures.push(...result.failures);
      return { lines: result.lines, failures, lastError: state.lastError, rateLimited: state.rateLimited };
    }

    const legacyGtx = config.translationMethod === "gtxFreeAPI" && isGtxLegacyEndpoint(config.url);
    if (taggedSubtitle || config.chunkSize === undefined || legacyGtx) {
      // Line-by-line concurrent translation. Soft-fail mirrors LLM context
      // mode (translateWithContext above): a single line's failure fills the
      // slot with the original text and tracks it for the TranslateFailurePanel,
      // letting peers finish. Auth errors (and post-abort cascades) still
      // propagate so Promise.all rejects and the caller's catch can route.
      const translatedLines = new Array(contentLines.length);
      const valuePolicy = config.independent ? meta?.valuePolicy : undefined;
      let lineCacheSuffix = cacheSuffix;
      if (taggedSubtitle) lineCacheSuffix += "_subtitleLineV1";
      if (config.independent) lineCacheSuffix += "_independentValueV1";
      if (valuePolicy?.cacheScope) lineCacheSuffix += "_" + valuePolicy.cacheScope;
      let completedCount = 0;

      const progressStep = Math.max(1, Math.floor(contentLines.length / 100));
      ctx.onProgress?.(0.5, contentLines.length);

      // Batched cache probe (ONE transaction) → indices that will hit cache.
      // baseDelay (default 200ms) exists to rate-limit REAL API calls; a cache
      // hit makes none, so throttling it just made a fully-cached re-run crawl
      // (耗时量级 = baseDelay × 行数 / 并发)。Used
      // only to SKIP the delay below; the translate path is unchanged (the
      // per-line cache check inside translateSingleWithGlossary still runs).
      const cacheHitIndices = new Set<number>();
      if (cache) {
        const hits = await cache.getMany(contentLines.map((line) => generateCacheKey(line, lineCacheSuffix)));
        // truthy 而非 `!= null` —— 与 translateCore / prefillFromLineCache 的
        // 命中判据【必须一致】(它们都把空串当未命中并真去翻译)。判成命中的话,
        // 这些行会跳过 abortableSleep(baseDelay) 却仍然发出真实请求:整批以满
        // batchSize 并发、零间隔打向那个本来要限速的端点,换来一波 429。
        for (let i = 0; i < contentLines.length; i++) {
          const hit = hits[i];
          if (hit && (!taggedSubtitle || extractStandaloneSubtitleLine(hit, getStandaloneSubtitleIndex(contentLines[i])))) cacheHitIndices.add(i);
        }
      }

      const promises = contentLines.map((line, index) =>
        limit(async () => {
          // Run-scoped liveness check — see the runController note above.
          // 必须 throw 级联标记而非裸 return:静默 return 会留下数组空洞,而
          // Promise.all 照样 resolve(排队任务在 abort 后才启动时没有任何任务
          // reject)—— 稀疏数组流回工具层,generateSubtitle 把空洞拼成字面
          // "undefined" 写进自动下载的文件。throw 让 Promise.all reject,
          // 工具层 isCascadedAbort 静默跳过装配/下载。
          if (runController.signal.aborted) throw new Error("Translation aborted");
          try {
            // Glossary on success only; the catch below soft-fills the raw source.
            const completed = meta?.completedLines?.[index];
            const translated = completed ?? await translateSingleWithGlossary(line, lineCacheSuffix, runtimeConfig, ctx, fullText, taggedSubtitle, valuePolicy);
            const final = documentType === "markdown" && isLlm ? restoreMarkdownWhitespace(line, translated) : translated;
            translatedLines[index] = final;
            ctx.emitLine?.({ index, original: line, translation: final });
          } catch (error) {
            // Auth error already tripped THIS run's controller inside translateSingle.
            // It must propagate raw so Promise.all kills the batch and the caller's
            // catch surfaces the real reason.
            if (isAuthError(error)) throw error;
            // run 已中止(auth 级联 / unmount abort):在飞请求死于裸
            // AbortError —— 原样上抛会被工具层按 isAbortError 当"超时"
            // 弹红 toast(卸载场景还弹在用户切去的页面上)。统一改抛级联标记,
            // isCascadedAbort → 工具层静默;peers 的 "Translation aborted" 本就
            // 是这个形态。
            if (runController.signal.aborted) throw new Error("Translation aborted");
            // Otherwise (network blip, 5xx, 4xx like a 422 thinking-param reject,
            // etc., after pRetry exhausted): soft-fail this line, keep peers running.
            ctx.noteError(error);
            translatedLines[index] = line;
            // line = real 1-based source position via meta.lineNumbers (ordinal
            // fallback for full-line callers); targetLanguage tags the target.
            if (line && line.trim()) failures.push({ text: line, line: failureLine(config, meta, index), index, lang: config.targetLanguage, file: meta?.fileName });
          }
          completedCount++;
          if (completedCount % progressStep === 0 || completedCount === contentLines.length) {
            ctx.onProgress?.(completedCount, contentLines.length);
          }
          // Skip the inter-line throttle for cache hits — they issued no API
          // request, so there's nothing to rate-limit (see cacheHitIndices).
          if (baseDelay > 0 && completedCount < contentLines.length && meta?.completedLines?.[index] === undefined && !cacheHitIndices.has(index)) {
            await abortableSleep(baseDelay, runController.signal);
          }
        }),
      );

      await Promise.all(promises);
      ctx.onProgress?.(contentLines.length, contentLines.length);

      return { lines: translatedLines, failures, lastError: state.lastError, rateLimited: state.rateLimited };
    }

    // Chunk-based translation (DeepL / DeepLX / Azure).
    // 空行不进 wire text —— 只翻非空行,空行按原索引回穿。⚠ 别把空行映射成
    // 分隔符:那会双写分隔符,split 多出一格,每个空行后的译文整体下移一格
    // (ASS 纯标签 cue / md raw 模式的静默 off-by-one)。
    const delimiter = config.translationMethod === "deeplx" ? "<>" : "\n";
    const sourceIdx: number[] = [];
    const nonBlankLines: string[] = [];
    for (let i = 0; i < contentLines.length; i++) {
      if (meta?.completedLines?.[i] === undefined && contentLines[i]?.trim()) {
        sourceIdx.push(i);
        // 内嵌换行扁平化为空格:chunk 路径按行 join/split 对齐 —— 一行变多行会让
        // 其后所有译文逐行错位。MT 路径丢失换行排版是可接受降级,错位不是。
        // (ASS 的 \N 已改走 ###n### 占位符,不再靠这里兜底;见 prepareAssForTranslation。)
        const flat = contentLines[i].replace(/\r?\n/g, " ");
        // deeplx 用 "<>" 作分隔符 —— 源文本里若含字面 "<>"(SQL/Pascal 不等号、
        // Java/C# 菱形 `List<>`),会被当成额外分隔符,split 后槽位多出一格,
        // 其后所有行错位、末行丢失。拆成 "< >" 中和掉(同换行扁平化的降级取舍)。
        nonBlankLines.push(delimiter === "<>" ? flat.replace(/<>/g, "< >") : flat);
      }
    }
    const out = contentLines.map((line, i) => meta?.completedLines?.[i] ?? line);
    if (nonBlankLines.length === 0) return { lines: out, failures, lastError: state.lastError, rateLimited: state.rateLimited };

    const text = nonBlankLines.join(delimiter);
    const chunkSize = config.chunkSize || 5000;
    const chunks = splitTextIntoChunks(text, chunkSize, delimiter);
    const translatedChunks: string[] = [];

    // 进度按【行】累计上报,不按块:块数对用户无意义(30 行字幕 1 块会显示
    // "1 / 1"),且 projection 弹窗把 current/total 渲染为 "CUE x / y"。
    const totalChunkLines = nonBlankLines.length;
    let chunkLinesDone = 0;
    // Soft-fail — auth errors and post-abort cascades propagate (kill the run);
    // everything else degrades locally instead of throwing away the whole file.
    // Without this, one chunk exhausting retries threw away every chunk that
    // had already succeeded (all-or-nothing for the DEFAULT free service).
    //
    // ⚠ 两类故障的降级【粒度不同】(处置为何相反见下面两处分支注释):
    //   · 请求失败(catch)      → 整块保留原文,该块每一行都进 failedK
    //   · 行数不符(mismatch)   → 逐行营救,只有营救仍失败的【单行】进 failedK
    // 所以 failedK 装的是「失败的行」,不是「失败的块」——别再按块去理解它。
    //
    // Real source line numbers ARE recoverable: sourceIdx[k] maps each non-blank
    // wire line k back to its contentLines index. Materialized from failedK AFTER
    // the loop (below) so the modal shows the pristine source text + true line
    // number — same as the LLM/line paths — instead of the newline-flattened
    // wire text.
    const failedChunkLines: FailedLine[] = [];
    // 软填(保留原文)的行号集合 —— 术语表 leak-through 只能套在【成功译文】
    // 上:对软填的源文套术语表会产出 "斯派克, hi" 式半本地化混合体,这正是
    // context/line 路径注释里明令禁止、失败面板又声称"保留了原文"的腐败输出。
    const failedK = new Set<number>();
    let chunkStartK = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const chunkLineCount = chunk.split(delimiter).length;
      const chunkKey = cache ? generateCacheKey(chunk, cacheSuffix) : undefined;
      const splitResponse = (value: string): string[] => {
        const rows = (delimiter === "<>" ? value.replace(/<>/g, "\n") : value).split("\n");
        while (rows.length > chunkLineCount && rows.at(-1) === "") rows.pop();
        return rows;
      };
      let produced: string[];
      try {
        const cached = chunkKey && cache ? await cache.get(chunkKey) : null;
        runController.signal.throwIfAborted();
        const cachedRows = cached ? splitResponse(cached) : [];
        if (cachedRows.length === chunkLineCount && cachedRows.every((row) => row.trim())) {
          produced = cachedRows;
        } else {
          if (cached && chunkKey && cache) await cache.delete(chunkKey);
          // Validate the whole chunk before caching it, including every required row.
          const translated = await translateSingle(chunk, cacheSuffix, { ...runtimeConfig, useCache: false }, ctx, fullText);
          produced = splitResponse(translated || "");
          if (chunkKey && cache && produced.length === chunkLineCount && produced.every((row) => row.trim())) {
            void cache.set(chunkKey, translated);
          }
        }
      } catch (error) {
        if (isAuthError(error)) throw error;
        // 同 line 路径:run 已中止时把裸 AbortError 规范成级联标记,
        // 工具层静默而不是误报"超时"。
        if (runController.signal.aborted) throw new Error("Translation aborted");
        ctx.noteError(error);
        // 软填原文,【不】逐行营救 —— 与下面 mismatch 分支的处置刻意相反,别统一:
        // 走到这里意味着 pRetry 已烧完整个重试预算(含退避与 429 冷却),服务当前
        // 就是不可用;逐行轰回去只是把一次失败放大成几十次注定失败。mismatch 那边
        // 恰好相反:请求【成功】了,服务健康,只是响应并/拆了行 —— 逐行重发大概率
        // 成功。传输层故障不营救,内容层故障才营救。
        // deeplx 的源块含 "<>" 分隔符,同样要还原成 \n 保持行对齐。
        produced = chunk.split(delimiter);
        for (let k = chunkStartK; k < chunkStartK + chunkLineCount; k++) failedK.add(k);
      }
      // A matching count with a blank slot is still incomplete. Preserve the
      // healthy rows in this run and let a later retry request the chunk again.
      let processed: string;
      if (produced.length !== chunkLineCount) {
        ctx.noteError(new Error(`translation line count mismatch in chunk ${i + 1}: sent ${chunkLineCount} lines, got ${produced.length} — the service merged or split lines; retrying this chunk line by line.`));
        const chunkSourceLines = chunks[i].split(delimiter);
        const rescued: string[] = new Array(chunkLineCount);
        for (let j = 0; j < chunkLineCount; j++) {
          if (runController.signal.aborted) throw new Error("Translation aborted");
          const srcLine = chunkSourceLines[j];
          try {
            const one = await translateSingle(srcLine, cacheSuffix, runtimeConfig, ctx, fullText);
            // 空串按失败处理(与「空串译文记失败」的既有约定一致);
            // 换行替换成空格:本流是 join("\n") 的,单行译文里混进一个换行会把
            // 【这一块其后每一行】整体下移 —— 正是这里要修的那种损坏。
            if (one && one.trim()) {
              rescued[j] = one.replace(/\r?\n/g, " ");
            } else {
              if (one && cache) await cache.delete(generateCacheKey(srcLine, cacheSuffix));
              rescued[j] = srcLine;
              failedK.add(chunkStartK + j);
            }
          } catch (err) {
            if (isAuthError(err)) throw err;
            if (runController.signal.aborted) throw new Error("Translation aborted");
            ctx.noteError(err);
            rescued[j] = srcLine;
            failedK.add(chunkStartK + j);
          }
          if (j < chunkLineCount - 1) await abortableSleep(config.delayTime || 200, runController.signal);
        }
        processed = rescued.join("\n");
      } else {
        // ⚠ 削掉的尾部空行【必须写回 processed】。上一版只削了本地副本 produced,
        // 推进 translatedChunks 的仍是原串 —— 于是服务多给的那个换行被判为"对齐"
        // 却仍留在文本里,后面 join("\n").split("\n") 重组时把【其后每一块】整体
        // 下移一行:某一行被抹空、下一行拿到上一行的译文、最后一行的译文丢失,
        // 而且 failures 是空的、进度绿色 100%。
        // 也就是说那个 while 削行不仅没帮上忙,还把本来会被检出的错位变成了静默
        // 损坏 —— 不削的话行数不符会命中上面的分支,走逐行营救。
        processed = produced.join("\n");
      }
      // 实时流:本块定稿后【在这里】一次性发射 —— 三条分支(行数正好 / 请求
      // 失败 / 逐行营救)出来时 processed 的行数都已等于 chunkLineCount,这是
      // 唯一同时覆盖它们的收口点。上一版把发射写在营救分支【里】,于是 chunk
      // 路径的默认服务(gtxFreeAPI)跑正常的一轮时一行都不出:只有服务并/拆
      // 了行、触发营救,面板才会有内容。
      // failedK 的槽位跳过 —— 它们装的是保留下来的原文,不是译文。
      // ⚠ 换回 contentLines 空间(sourceIdx[k]),且 original 取【原始】
      // contentLines[i] 而非 chunkSourceLines[j]:后者是进 wire 前压过的
      // (换行→空格、deeplx 的 "<>"→"< >"),拿它上屏等于把降级后的形态当原文
      // 展示给用户。
      // ⚠ 发射前必须过 applyGlossary,判据必须和下面重组时的 `unusable` 一致 ——
      // 这两件事都在【本循环之后】才对输出做,发射点在循环【之内】,漏掉哪个
      // 面板就和最终文件对不上:
      //   · 不过 applyGlossary → 配了术语表时面板显示未强制术语的译文,用户看
      //     着「Spike」下载下来却是「斯派克」(chunk 是默认服务 gtxFreeAPI 的路)
      //   · 只跳 failedK → 服务把某槽吐成空串时,它在这里还没进 failedK(要等
      //     下面 `unusable` 才判),于是被当成功行发出去,面板渲染成「原文 +
      //     空白译文」,像渲染坏了,而同一行随后被记为失败
      if (ctx.emitLine) {
        const finalLines = processed.split("\n");
        for (let j = 0; j < chunkLineCount; j++) {
          const k = chunkStartK + j;
          const translated = finalLines[j];
          if (failedK.has(k) || translated === undefined || translated.trim() === "") continue;
          const i = sourceIdx[k];
          ctx.emitLine({ index: i, original: contentLines[i], translation: applyGlossary(ctx, translated, config.targetLanguage) });
        }
      }
      translatedChunks.push(processed);
      chunkStartK += chunkLineCount;
      chunkLinesDone += chunkLineCount;
      ctx.onProgress?.(chunkLinesDone, totalChunkLines);
      if (i < chunks.length - 1) await abortableSleep(config.delayTime || 200, runController.signal);
    }

    // Materialize failures from failedK → pristine source line + real line number
    // (meta.lineNumbers maps the contentLines index to the physical source line
    // when the caller's array is filtered/derived). failedK is ascending (insertion
    // order); the panel re-sorts by (file, lang, line) anyway. Every k indexes a
    // non-blank line by construction, so no blank ever shows up in the panel.
    for (const k of failedK) {
      const i = sourceIdx[k];
      failedChunkLines.push({ text: contentLines[i], line: failureLine(config, meta, i), index: i, lang: config.targetLanguage, file: meta?.fileName });
    }
    failures.push(...failedChunkLines);

    // 循环出来时每一块的行数都【已经】等于它发出去的行数 —— 三条路各自保证:
    // 行数正好(原样收下)、请求失败(整块换成源文)、行数不符(逐行营救,
    // rescued 数组长度就是 chunkLineCount)。所以 join 之后的总行数必然对齐
    // sourceIdx,不需要(也不该)再做整份级判定。
    const translatedNonBlank = translatedChunks.join("\n").split("\n");

    // Reassemble: translation k lands at its original index; blank source
    // lines pass through verbatim.
    // Glossary leak-through net (whole-text MT has no in-model glossary
    // channel) applies to SUCCESSFUL translations only — every slot in failedK
    // (a failed chunk's lines, or a single line that even the per-line rescue
    // couldn't translate) plus unmatched slots keep the raw source untouched,
    // same convention as the context/line paths. No-op when no term matches
    // this target language.
    for (let k = 0; k < sourceIdx.length; k++) {
      const translated = translatedNonBlank[k];
      // 空串也算不可用。行数对得上、但某个槽位回来是空的(整段 MT 把纯标点/
      // emoji 行吞掉是常见形态),此前 `=== undefined` 判不到:空串被原样写进
      // 输出且【不记失败】。字幕侧碰巧被 assembleSubtitleOutput 的空译文回退
      // 兜住,Markdown 没有这层网 —— 那一段散文就从导出的 .md 里静默消失,
      // 而进度条是绿色 100%。空源行不会走到这里(sourceIdx 只收非空行)。
      const unusable = failedK.has(k) || translated === undefined || translated.trim() === "";
      out[sourceIdx[k]] = unusable ? contentLines[sourceIdx[k]] : applyGlossary(ctx, translated, config.targetLanguage);
      // 兜底:上面的按块对齐理应让 undefined 不再出现,真出现了也必须记一条
      // 失败 —— 静默保留原文正是这里要防的失败形态。failedK 的行已记过。
      if (unusable && !failedK.has(k)) {
        const i = sourceIdx[k];
        failures.push({ text: contentLines[i], line: failureLine(config, meta, i), index: i, lang: config.targetLanguage, file: meta?.fileName });
      }
    }
    return { lines: out, failures, lastError: state.lastError, rateLimited: state.rateLimited };
  } catch (error) {
    console.error(`Error translating content: ${formatErrorWithCause(error)}`, error);
    throw error;
  } finally {
    unchain();
  }
};

/**
 * Core reachability probe: runs one real "Hello, world!" translation and THROWS
 * on failure, so callers can classify the error (transient vs definitive). Used
 * by the translator's smart pre-flight gate (web validate(), CLI pre-flight);
 * testTranslationWithTimeout wraps it for the "Test Connection" buttons.
 * 住在 pipeline(而非 barrel)是为了 Node 可用:barrel 带 "use client" 与
 * IndexedDB,CLI 导不进来。
 */
export const runReachabilityProbe = async (translationMethod: TranslationMethod, config: Partial<TranslateTextParams>, systemPrompt?: string, userPrompt?: string, signal?: AbortSignal): Promise<string> => {
  const params: TranslateTextParams = {
    text: "Hello, world!",
    targetLanguage: "zh",
    sourceLanguage: "en",
    cacheSuffix: "test",
    translationMethod,
    useCache: false,
    ...config,
    // 单发可达性探测本身就是一次独立会话：缺 sessionId 会让声明了 sessionHeader 的
    // provider（如 opencodeGo 的 x-opencode-session）在「测试连接」和预检直接 400。
    sessionId: config?.sessionId?.trim() || newSessionId(),
    ...(systemPrompt && { systemPrompt }),
    ...(userPrompt && { userPrompt }),
    ...(signal && { signal }),
  };
  try {
    const service = (await loadTranslationServices())[translationMethod];
    const result = await service(params);
    if (!result) throw new Error("Translation Test failed, no result received.");
    return result;
  } catch (error) {
    // max_tokens 截断【不算不可达】—— 服务器已经回答了，而可达性正是
    // 这个探测唯一要测的东西。不特判的话：自托管 MT 的输出上限按输入长度
    // 缩放，探测文本 "Hello, world!" 只能拿到地板值 64 tokens，模型一旦没及时
    // 发 eos 就会 finish_reason==="length" → 该消息在 NON_RETRYABLE_MESSAGES 里
    // → 预检闸走硬阻断分支，而成功才会 memoize，于是【每次重试都再烧
    // 一次生成、永远开不了工】。而逐行跑时同一个错误只是单行软失败 ——
    // 恰好违反 PREFLIGHT_PROBE_METHODS 自己声明的契约：“单发探测不得比它所
    // 守护的翻译更严”(见 retry.ts isRetryableError 的注释)。
    if (error instanceof Error && error.message.includes("max_tokens reached")) return "";
    throw error;
  }
};
