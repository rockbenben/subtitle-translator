import type { AdjustableThinking, ModelThinking, ThinkingProtocol } from "./thinking";

export interface TranslationProvider {
  value: string;
  label: string;
  docs?: string;
  apiKeyUrl?: string;
}

// Derived from the registered products in catalog.ts.
// Literal union gives IDE autocomplete; `(string & {})` keeps the type open
// for user-supplied strings while preserving completions.
export type TranslationMethod = keyof typeof import("./registry").defaultConfigs | (string & {});


/**
 * 一次翻译请求的全部参数 = provider 配置里会随请求发出的那部分(Omit 掉纯编排旋钮)+ 本次请求特有的字段。
 * 字段语义见 TranslationConfig，这里不重抄。
 */
export interface TranslateTextParams extends Omit<TranslationConfig, "chunkSize" | "delayTime" | "batchSize" | "contextBatchSize" | "contextWindow" | "thinkingEffort"> {
  text: string;
  cacheSuffix: string;
  translationMethod: string;
  targetLanguage: string;
  sourceLanguage: string;
  useCache?: boolean;
  /**
   * Origin of the relay to use when `useRelay` is on. Empty/absent = the
   * built-in one. GLOBAL, not per-provider: it travels beside `useRelay`
   * rather than inside the provider config because one self-hosted Worker
   * serves every provider under the same /api/{provider} contract.
   */
  relayBase?: string;
  /**
   * 本轮翻译的会话 id（**每轮一个、轮内稳定**）。流水线在 `runTranslateLines` 里生成一次，
   * 之后本轮的每个请求都带同一个值；`runReachabilityProbe` 也会为每次独立的测试连接/预检
   * 请求生成一个会话 id。只有声明了 `sessionHeader` 的 provider 会用到它
   * （哪些 provider 声明了，以 registry 为准）。
   *
   * ⚠ 为什么必须是「每轮」而不是常量或每请求随机：
   *   - 常量 → 等于告诉上游"几千个不相关的对话是同一个会话"，恰是它在监控的那类异常流量；
   *   - 每请求随机 → 拿不到任何 routing / prompt caching 收益（上游要的正是"同一轮对话
   *     稳定"），还多一份噪声。
   */
  sessionId?: string;
  // Resolved for the exact model and original endpoint before relay routing.
  reasoningEffort?: ThinkingDirective;
  // Active glossary terms in the provider's native wire shape —— 消费方是服务实现，
  // 逐 SKU 的线格式见 services/traditional.ts 的 qwenMt（translation_options.terms，
  // 模型内术语干预）；其余 LLM 服务经 `glossaryBlock` 拿术语。
  glossaryTerms?: Array<{ source: string; target: string }>;
  // Per-request glossary prompt fragment (only the terms this text contains),
  // composed by the orchestrator. LLM services place it on the DYNAMIC side of
  // the user message — after the static prefix, before the content. It must
  // never be folded into systemPrompt: system heads the provider cache prefix,
  // and a per-request block there defeats prefix caching for every provider
  // (subtitle-translator#53).
  glossaryBlock?: string;
  fullText?: string; // Optional: complete text for ${fullText} variable
  signal?: AbortSignal; // Optional: for request cancellation
}

export const REASONING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

// Keep preferences scalar so switching models, import/export and cache keys
// all carry one mutually exclusive choice. Budget units are reasoning tokens.
export type ThinkingDirective = ReasoningEffort | "off" | "auto" | "on";

export type TranslationService = (params: TranslateTextParams) => Promise<string>;

/**
 * 全局运行旋钮 —— 不属于任何 provider config,却决定每次请求行为的五个值。
 * 网页壳从各 useLocalStorage 键取,CLI 壳经 pickRuntimeGlobals 从设置文件取,
 * 两边都只能通过 buildRuntimeConfig(pipeline.ts)并进 runtime config。
 *
 * 每个键【必填】(值可为 undefined):新增旋钮时先加在这里,两个薄壳的
 * 调用点同时编译失败 —— 用类型系统替代"两份手抄清单要记得同步"
 * (relayBase 曾在 CLI 清单上漏接过)。
 */
export type RuntimeGlobals = {
  systemPrompt: string | undefined;
  userPrompt: string | undefined;
  retryCount: number | undefined;
  requestTimeoutSec: number | undefined;
  relayBase: string | undefined;
};

export interface TranslationConfig {
  apiKey?: string;
  url?: string;
  region?: string;
  model?: string;
  /** Yandex AI Studio folder ID — per-tenant scope assembled into model URIs (gpt://<folderId>/<model>). */
  folderId?: string;
  temperature?: number;
  /**
   * Cap on model output tokens. Undefined / 0 = no cap (vendor default). Primary use case: local
   * Ollama small models that hallucinate into repeating loops — capping max_tokens at a sane value
   * (e.g. 2048) lets the loop self-terminate at the cap, surface as a (likely truncated) response,
   * and hand control back to retry/error flow instead of hanging until requestTimeoutSec.
   */
  maxTokens?: number;
  chunkSize?: number;
  delayTime?: number;
  batchSize?: number;
  contextBatchSize?: number;
  contextWindow?: number;
  systemPrompt?: string;
  userPrompt?: string;
  /** When false, omit the system message (Custom OpenAI-compat — Gemma-style chat templates rejecting system role). */
  sendSystemPrompt?: boolean;
  useRelay?: boolean;
  /**
   * One mutually exclusive effort, switch or token budget per model.
   * Missing or obsolete choices use the verified endpoint policy.
   * Per-call params (TranslateTextParams) expose a single flat `reasoningEffort`;
   * orchestrator derives it from this record at translate-time via deriveThinkingParams.
   */
  thinkingEffort?: Record<string, ThinkingDirective>;
  /** Qwen-MT domains hint. */
  domains?: string;
}

export type ServiceCategory = "machine-translation" | "llm" | "aggregator";

type BaseProvider<Model> = {
  thinkingProtocol?: ThinkingProtocol;
  /**
   * `label` 的写法约定 —— 这些字符串【不走 i18n】,会原样显示给所有语言的用户，
   * 所以不能写中文 (tokenhub 曾写成「广州」「新加坡」,英文/日文界面上就是两个方块字)。
   * 也不要在 label 里标「(默认)」:哪个在用由高亮表达 (见 TranslationSettings 的
   * 端点标签),写进文案就是同一事实编码两遍，而且各家标法还会不一致。
   * 一条原则:label 写【能把这个选项跟同组其他选项区分开的那个信息】,别写别处
   * 已经有的。点中标签后完整地址就显示在下面的输入框里，所以能从地址读到的东西
   * (端口、路径) 通常不该进 label;provider 名也不该重复 (LiteLLM 下面再挂个叫
   * "LiteLLM" 的选项等于没说)。反过来，泛词 (`Local`) 或裸主机名 (`translate-pa`)
   * 同样不合格 —— 它们没说清那是什么。
   * 落到几类上：
   *   - 地域 (同一服务的国内/海外节点):统一 `Mainland (CN)` / `International`
   *     / `US`,别用城市名 —— 用户关心的是"哪个区",不是机房在哪座城
   *   - 产品线 / 协议 (不是地域):照厂商叫法并点明区别，如 doubao
   *     `Pay-as-you-go` / `Token Plan (CN)`、gtxFreeAPI `Google translate-pa` /
   *     `Google gtx (legacy)`(两者是两套协议，见 services/traditional.ts 的分流)
   *   - 多个本地运行时 / 自建网关：产品名就是区分点，`LM Studio` / `Ollama` /
   *     `llama.cpp` / `LiteLLM`,不必写端口 (地址栏里有)
   */
  label: string;
  category: ServiceCategory;
  /**
   * UI 默认隐藏的 provider。服务/缓存/重试/CLI 等一切【行为层】视图照常包含
   * (导入设置选中后全套功能可用),只从网页的服务选择器与「已配置」chips 里过滤，
   * 用户在 TranslationSettings 里显式打开开关后才出现 (getVisibleCategorizedOptions
   * 是唯一过滤点)。
   *
   * 存在理由不是"实验性功能",而是【目录下发】:365 系列的 legend-talk 把
   * 订阅套餐端点 (火山 Coding Plan、阿里 Token Plan) 当一等公民，那些厂商事实
   * (模型 id、思考 wire) 需要一个单一事实源经 sync-provider-catalog 下发，
   * 生成器不过滤 hidden。本工具自己不主动展示的原因见 volcengine / alibaba
   * 条目注释 (官方文档的封号风险)。
   */
  hidden?: true;
  /**
   * `docs` 只给【一个芯片就是一个独立产品】的那种端点用（Custom 底下的
   * LM Studio / Ollama / LiteLLM…）：provider 级的 docs 对它们没有意义，
   * 而这恰恰是最需要文档的一条路 —— 用户要照着上游文档把服务先跑起来。
   * 同一服务的地域/计费变体（qwen 三地域之类）共用 provider 级 docs，不写。
   */
  docs?: string;
  apiKeyUrl?: string;
  /**
   * Quick-pick endpoints surfaced as tags above the URL field. Useful for
   * providers with multiple regional / product variants (Qwen mainland/intl/us,
   * MiniMax io/cn, mimo 按量/Token Plan) and for Custom (llm) where it
   * lists common local/cloud OpenAI-compat servers as starter URLs.
   * Convention: for providers with an implicit runtime default (OpenAI-compat
   * `endpoint` or a populated `defaults.url`), `endpoints[0].url` should match
   * that default — so the active tag highlights correctly.
   *
   * ⚠ 这个数组同时是【中转侧的 allowlist】:relay provider 的 endpoints 必须与
   * scripts/llm-proxy-worker.js 里同名 provider 的 URL 集合完全一致
   * (workerParity.test.ts 机械校验)。客户端走中转时把选中的官方端点作为
   * `?endpoint=` 传给 Worker,Worker 校验它属于该集合后转发 —— 所以【每个官方
   * 变体都能走中转】,不需要逐个手工开路由。
   *
   * 曾经这里有个 `relayKey` 字段 (变体各自对应一条 Worker 路由),已删除：它把
   * 「用哪个官方端点」(provider 事实) 和「走哪条中转路由」(传输细节) 绑死，要求
   * 每个变体手工 opt-in，一变体选中就静默失去中转 —— 恰恰是网络受限用户最需要它的时候。
   */
  endpoints?: Array<{ label: string; url: string; docs?: string }>;
  /** Additional exact relay URLs for staged migrations; not selectable presets. */
  relayAdditionalEndpoints?: readonly string[];
  /**
   * Curated quick-pick model dropdown surfaced on the model input
   * (TranslationSettings → AutoComplete). Users can still type any value —
   * the list is a convenience, not a whitelist. Provider's `defaults.model`
   * (custom kind) or `defaultModel` (openai-compat kind) should appear here
   * so the active model highlights in the dropdown.
   *
   * Why curated: LLM SKUs churn fast (monthly cadence for some vendors), and
   * the previous text-only input forced every user to manually track the
   * vendor's current naming. Listing 2-3 popular SKUs per provider lets
   * users one-click switch tier (flagship / cheap / reasoning).
   *
   * Only declare thinking for verified model controls. Resolve the endpoint
   * separately before displaying or serializing any of these options.
   */
  models?: ReadonlyArray<Model>;
};

export type ProviderModel = {
  label: string;
  value: string;
  selection?: "preset";
  thinking?: ModelThinking;
};

// Unknown IDs are already accepted. Declare a manual ID only for a verified control.
export type ManualModel = { selection: "manual"; value: string; label?: string; thinking: AdjustableThinking };
type BlockedModel = { selection: "blocked"; value: string; thinking?: never };
export type CatalogModel = ProviderModel | ManualModel | BlockedModel;

/** OpenAI-compatible providers driven by the shared chat-completions factory. */
export type OpenAICompatProviderSpec<Model = ProviderModel> = BaseProvider<Model> & {
  kind: "openai-compat";
  endpoint: string;
  defaultModel: string;
  /**
   * Absence = the provider NEVER gets a temperature (no config field → UI hides
   * the input, wire request omits the param, server default applies). Used for
   * lineups that reject/lock it: OpenAI GPT-5.x (400 on non-default), Moonshot
   * kimi-k2.x (locked, other values error). Presence = normal tunable default.
   */
  defaultTemperature?: number;
  /** Extra headers to merge into every upstream request (OpenRouter attribution etc). */
  extraHeaders?: Record<string, string>;
  /**
   * 这个 provider 要求把**本轮会话 id** 放进哪个请求头。只声明【头名】——
   * 值由流水线每轮生成（`TranslateTextParams.sessionId`），registry 是静态数据填不了值。
   *
   * ⚠ 用这个字段而不是往 `extraHeaders` 里塞常量：会话 id 的语义是"每轮对话一个稳定值"，
   * 常量等于谎称几千个不相关的对话是同一个会话。见 types.ts 里 sessionId 的注释。
   * ⚠ 加了这个头的 relay provider，头名**必须**同时进 Worker 的 FORWARDED_HEADERS
   * （那份集合兼作 CORS 允许列表，缺了就是"浏览器死在预检 + 中转静默剥掉"）——
   * workerParity.test.ts 第三条断言机械校验这件事。
   */
  sessionHeader?: string;
  /**
   * Factory default for the user's `useRelay` config toggle — the exact same
   * spec↔config pairing as defaultModel↔model and defaultTemperature↔temperature.
   * Presence = this provider has a Cloudflare relay route (UI renders the
   * toggle); value = the toggle's initial state. The user's toggle ALWAYS has
   * the final say — relay is never forced (今天实测的"直连必死"不是永恒事实，
   * 上游修了 CORS 用户应能自行切回直连):
   *   - false: direct by default; relay is the escape hatch for CORS-walled
   *     networks/origins.
   *   - true: relay by default because browser-direct is broken as of the
   *     verification date noted on the entry (tokenhub: preflight 404).
   * Members need a matching /api/{key} Worker route (scripts/llm-proxy-worker.js).
   *
   * 【规范】固定端点的 openai-compat provider 一律带这个字段 (通常 false):
   * 逃生口与 url 字段同理全员配发 —— 谁会被上游拦无法预判，而且自部署 Worker 的
   * 用户拿到的文件应当开箱全覆盖，不该要求他们会改代码。【缺席】只允许结构性
   * 加不了的：端点由用户掌控 (llm/azureopenai/nvidia —— 中转没有固定
   * 上游可写)、协议不是固定地址的 chat/completions(gemini 把 model 拼在 URL
   * 路径里，pass-through 转发不了)。
   */
  defaultUseRelay?: boolean;
};

/** Providers with hand-written implementations (Claude, Gemini, Azure OpenAI, Nvidia, Custom LLM, all MT). */
export type CustomProviderSpec<Model = ProviderModel> = BaseProvider<Model> & {
  kind: "custom";
  defaults: TranslationConfig;
};

export type ProviderSpec = OpenAICompatProviderSpec | CustomProviderSpec;

export type CatalogProvider = OpenAICompatProviderSpec<CatalogModel> | CustomProviderSpec<ProviderModel | ManualModel>;
