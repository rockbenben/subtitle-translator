import { auto, fixed, optional, required, toggle, unsupported, LOW_HIGH_MAX, STANDARD, WITH_MAX, WITH_XHIGH, type Levels } from "./thinking";
import type { CatalogProvider, CustomProviderSpec, ManualModel, ProviderModel } from "./types";

// 运行时地址和文档链接只定义一次。Custom 走 Chat；两个本地 MT 只推荐能原样
// 接收预渲染提示词的运行时。预设链接指向运行时文档，不是模型卡。
const LM_STUDIO = { label: "LM Studio", url: "http://127.0.0.1:1234/v1/chat/completions", docs: "https://lmstudio.ai/docs/developer/openai-compat" } as const;
const OLLAMA = { label: "Ollama", url: "http://127.0.0.1:11434/v1/chat/completions", docs: "https://docs.ollama.com/api/openai-compatibility" } as const;
// ⚠ 2026-10-21 复核更正：端口 8080 → 9931。上游默认端口已是 9931(源码 common/common.h
//   `port = 9931`,README 的 --port 选项表同);8080 只出现在官方 Docker 示例里
//   (docker run -p 8080:8080 … --port 8080)—— 照芯片点进去 = 连接被拒。
const LLAMA_CPP = { label: "llama.cpp", url: "http://127.0.0.1:9931/v1/chat/completions", docs: "https://github.com/ggml-org/llama.cpp/tree/master/tools/server" } as const;
const KOBOLDCPP = { label: "koboldcpp", url: "http://127.0.0.1:5001/v1/chat/completions", docs: "https://github.com/LostRuins/koboldcpp/wiki" } as const;

// Rapid-MLX（Apple Silicon）：rapid-mlx serve <model> --port 8000。
// 显式指定端口才能与预设一致；省略时会在 8000–8009 内选第一个可用端口。
// 浏览器跨域默认不放行，直连须通过 --cors-origins <网页 origin> 明确授权；CLI 不受 CORS 限制。
// 官方 routes/completions.py 将 prompt 直接交给生成引擎，不套聊天模板；
// 贡献者也在 subtitle-translator#103 用单词提示词核实过。故 Chat 与裸补全两张表都收录。
const RAPID_MLX = { label: "Rapid-MLX", url: "http://127.0.0.1:8000/v1/chat/completions", docs: "https://github.com/raullenchai/Rapid-MLX" } as const;

/** Custom (llm) uses /v1/chat/completions. */
const LOCAL_RUNTIME_ENDPOINTS = [LM_STUDIO, OLLAMA, LLAMA_CPP, KOBOLDCPP, RAPID_MLX] as const;

/**
 * TranslateGemma / MiLMMT —— 它们把提示词【预渲染】后打 /v1/completions，整条
 * 设计的保证是「服务端不再套任何模板」。
 *
 * ⚠ 【Ollama 不在这张表里，是结构性的，不是漏了】。Ollama 的 OpenAI 兼容层在
 * /v1/completions 上【仍然套 Modelfile 模板】—— 源码三行为证 (2026-08-22 核对
 * ollama/main)：
 *   1. api/types.go        `// Raw set to true means that no formatting will be applied to the prompt.`
 *   2. openai/openai.go    FromCompleteRequest 构造 api.GenerateRequest 时【没有设 Raw】→ 默认 false
 *   3. server/routes.go    `if !req.Raw { tmpl := m.Template … }`
 * 于是我们精心预渲染的提示词会被再包一层（包成什么取决于导入时那个 GGUF 带的
 * 模板，我们完全控制不了）—— 正是这条路存在要消灭的"模板抽奖"。给它一个芯片
 * 等于一键把用户送上一条保证不成立的路，还没有任何提示。
 *
 * 想在 Ollama 上跑这两个模型的用户仍可手填地址（url 字段没堵死），但那是用户
 * 的显式选择，不是我们的推荐。添加新运行时时，请分别判断它属于哪张表 ——
 * 判据就一条：它的 /v1/completions 是不是真的原样透传。
 */
const RAW_PROMPT_RUNTIME_ENDPOINTS = [LM_STUDIO, LLAMA_CPP, KOBOLDCPP, RAPID_MLX] as const;

const QWEN_SG = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions";
const QWEN_US = "https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions";

// 每个厂商的预设、手填和拦截规则都在同一个 models 数组里。新增产品时同步更新文件末尾的 catalog。
// 选型依据与检查方法见 docs/provider-maintenance.md。

// #region GTX API (Free)

const gtxFreeAPI = {
  kind: "custom",
  category: "machine-translation",
  label: "GTX API (Free)",
  // chunkSize 触发 useTranslationState 的 chunk 路径：整批行按 \n 拼成
  // ~5000 字符块，每块一个请求 (translateHtml 原生接受文本数组)。相比逐行一请求，
  // 请求数大幅下降，免费共享端点的 IP 限流压力随之减弱;残余 429 仍由共享冷却闸
  // (lib/translation/retry.ts rateLimitGate) 全局暂停后自动恢复。
  // batchSize 只服务 line 路径兜底 (chunk 路径是顺序循环，不读它)。
  //
  // url 可切换网关，服务实现按 URL 形状分流协议 (见 services/traditional.ts):
  //   - 含 /translate_a/ → legacy 表单协议 (被 Google 反滥用墙拦截的旧端点，
  //     但墙按 IP 信誉放行，部分地区/IP 仍可用，保留作备选)
  //   - 其余 (默认 translate-pa，或用户自建同协议镜像)→ translateHtml 数组协议
  //
  // ⚠ 这是本站【默认】服务，开箱就走它 ⇒ 改这条前要实测一次，不能只读文档。
  // 实测状态：两条芯片都通 —— translate-pa 的 /translateHtml 直接回译文（硬编码的
  // 公共 X-Goog-API-Key 仍在放行）、`sl=auto` 照回检测语言；legacy 芯片的
  // translate_a/single?client=gtx 也通（那堵墙按 IP 信誉放行，不是所有人都撞得上）。
  // ⚠ 【两个网关的形态差不是一回事】：正文里的 HTML 标签在默认的 translate-pa 上【被当
  // 标记吞掉】（`This is <b>bold</b> text` → 「这是粗体文本」，标签没了、译文照给），
  // legacy 却原样带回（`\u003cb\u003e` 形态）。emoji 两支都原样保留（16 个语种实测，旗帜、
  // 肤色修饰符、ZWJ 连字族都没丢）—— 「emoji 会被换成 `？？`」那种降级复现不出，别再照它下结论。
  defaults: { url: "https://translate-pa.googleapis.com/v1/translateHtml", chunkSize: 5000, delayTime: 200, batchSize: 100 },
  endpoints: [
    { label: "Google translate-pa", url: "https://translate-pa.googleapis.com/v1/translateHtml" },
    { label: "Google gtx (legacy)", url: "https://translate.googleapis.com/translate_a/single" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Edge API (Free)

const edgeFreeAPI = {
  kind: "custom",
  category: "machine-translation",
  // 微软 Edge 浏览器内置翻译的免费后端：免 key、免 auth 的 /translatetext 口
  // (Azure Translator 引擎；见 services/traditional.ts 的 edgeFreeAPI —— 2026-10 从老的
  // /translate/auth JWT 两步流迁来，那个 auth 口已 404)。与 gtxFreeAPI 同为零配置免费服务，
  // 互为备胎：Google 反滥用墙收紧时用户可一键切到 Edge，反之亦然。
  // 实测状态：/translatetext?from=&to=&isEnterpriseClient=false 直接回译文，`from=`
  // (auto) 也照走检测 —— 迁口之后这条免费路的形态没变过。
  label: "Edge API (Free)",
  defaults: { batchSize: 100 },
} satisfies CatalogProvider;

// #endregion

const tinytranslate = {
  kind: "custom",
  category: "machine-translation",
  label: "TinyTranslate (Beta)",
  docs: "https://github.com/dkaraush/tinytranslate",
  defaults: { batchSize: 1 },
} satisfies CatalogProvider;

// #region Google Translate

const google = {
  kind: "custom",
  category: "machine-translation",
  label: "Google Translate",
  docs: "https://docs.cloud.google.com/translate/docs/setup",
  defaults: { apiKey: "", delayTime: 200, batchSize: 100 },
} satisfies CatalogProvider;

// #endregion

// #region DeepL

const deepl = {
  kind: "custom",
  category: "machine-translation",
  label: "DeepL",
  docs: "https://developers.deepl.com/api-reference/translate/request-translation",
  apiKeyUrl: "https://www.deepl.com/your-account/keys",
  defaults: { url: "", apiKey: "", chunkSize: 5000, delayTime: 200, batchSize: 20 },
} satisfies CatalogProvider;

// #endregion

// #region DeepLX (Free)

const deeplx = {
  kind: "custom",
  category: "machine-translation",
  label: "DeepLX (Free)",
  docs: "https://deeplx.owo.network/endpoints/free.html",
  // ⚠ 上面那个 docs 域名【只是文档站】，不提供公共实例（根路径 200 是文档，
  // GET /translate 404），别把它当可用 URL。契约面 = POST /translate {text, target_lang,
  // source_lang} → {data: string}，与 services/traditional.ts 的实现一致；内置兜底 URL
  // (services/shared.ts 的 THIRD_PARTY_ENDPOINTS.deeplx) 就只有这一个 `/translate` 面 ——
  // 同机的 /jsonrpc 回 404，别照上游文档去探 JSONRPC 形状。
  // ⚠ 这台是【所有人共用一个出口 IP】的免费实例，DeepL 按 IP 限流：实测常态是
  // 429 `{code:429,msg:"…upstream IP has been temporarily rate-limited by DeepL"}`（string /
  // array / 缺 source_lang / 小写码四种形状同回），夹杂 Cloudflare 的 500 页。那是这台实例
  // 的固有抖动，既不代表镜像挂了、也不代表我们发错形状；429 由共享冷却闸接住。
  // 该兜底实例仍回 alternatives 数组，而文档说 v1.2.0 起恒为 null —— 我们只读 data，不受影响。
  defaults: { url: "", chunkSize: 1000, delayTime: 200, batchSize: 10 },
} satisfies CatalogProvider;

// #endregion

// #region Azure Translate

const azure = {
  kind: "custom",
  category: "machine-translation",
  label: "Azure Translate",
  docs: "https://learn.microsoft.com/azure/ai-services/translator/text-translation/reference/v3/translate",
  defaults: { apiKey: "", chunkSize: 10000, delayTime: 200, region: "eastasia", batchSize: 100 },
} satisfies CatalogProvider;

// #endregion

// #region Qwen-MT

const qwenMt = {
  kind: "custom",
  category: "machine-translation",
  label: "Qwen-MT",
  docs: "https://help.aliyun.com/model-studio/machine-translation",
  apiKeyUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key",
  defaults: { url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", apiKey: "", domains: "", model: "qwen-mt-flash", batchSize: 20 },
  endpoints: [
    { label: "Mainland (CN)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" },
    { label: "International", url: QWEN_SG },
    { label: "US", url: QWEN_US },
  ],
  // qwen-mt-turbo 不收录，理由是【厂商自己指路 flash】：官方对比表那一行对自身的说明
  // 原话是「turbo 模型后续不再更新，建议选用效果与功能均更优的 flash 模型」—— 于是我们
  // 不给它一个下拉位。（那张表如今连 turbo 整行都撤掉了，只剩 92 语种表的标题还写着
  // 「qwen-mt-plus/flash/turbo 支持的语言 (92 种)」⇒ 一个厂商连说明行都撤掉的档位，
  // 更不该占下拉位。）⚠ 别把它写成"已下架"，那句话不成立：语种表还认它，没有证据说
  // 它已被停服，手填仍可调。
  // qwen-mt-lite-us 是美区分部署版本，
  // 仅在 international endpoint 才可用，不放主清单避免误选。
  // ⚠ 目录实拉（175 条）里 MT 型号是 qwen-mt-uni / lite / flash / plus 四条，在册三条
  // 全部命中；多出来的【qwen-mt-uni 不收】，理由是实测而不是"文档没写"：用本服务的请求
  // 形状（translation_options）打它，回 400 "InvalidParameter: missing required field:
  // input.target_lang"，不带 translation_options 也是同一条 —— 它要的是 `input` 参数包，
  // 与本 provider 的 wire 不是同一个契约。同一次探针里 qwen-mt-flash 用同形状回 200，
  // 所以这不是我们发错了形状。要收它得按型号分叉请求体（一个 provider 两套入参形状），
  // 那是另一个决定，不是补一行 id。
  models: [
    { label: "Qwen-MT Flash", value: "qwen-mt-flash" },
    { label: "Qwen-MT Plus", value: "qwen-mt-plus" },
    { label: "Qwen-MT Lite", value: "qwen-mt-lite" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region TranslateGemma

const translategemma = {
  kind: "custom",
  category: "machine-translation",
  // Google's TranslateGemma family — translation-specialized Gemma derivative
  // with a non-standard chat template (structured `content` array w/ lang
  // codes). The service implementation pre-renders the template and POSTs to
  // /v1/completions to bypass servers that normalize multimodal content
  // (notably LM Studio's OpenAI-compat layer).
  label: "TranslateGemma",
  docs: "https://huggingface.co/collections/google/translategemma",
  // Local runtimes (see RAW_PROMPT_RUNTIME_ENDPOINTS) usually don't require
  // an API key. Gated setups do: LM Studio's "require API key" toggle, vLLM `--api-key`, or
  // an auth reverse proxy. URL stays the primary credential (URL_IS_PRIMARY_CRED),
  // apiKey is offered as optional — the service attaches `Authorization: Bearer`
  // only when it's set, so leaving it blank keeps the keyless local flow intact.
  // No temperature field — Google's model card uses greedy decoding
  // (`do_sample=False`); the model wasn't trained for sampling and
  // non-zero values degrade output. Service hardcodes temperature=0
  // so LM Studio's UI default (typically 0.7-1.0) doesn't bleed in.
  //
  // `defaults.url` stays empty intentionally — same as Custom (OpenAI-compat).
  // Local runtimes use different ports (see RAW_PROMPT_RUNTIME_ENDPOINTS);
  // shipping any one as the default would mislead users on the others. Empty default
  // → status starts as "needs-config" and forces
  // an explicit endpoint pick from the chips below.
  defaults: { url: "", apiKey: "", model: "translategemma-4b-it", batchSize: 10, delayTime: 200 },
  endpoints: [...RAW_PROMPT_RUNTIME_ENDPOINTS],
  // google/ 官方权重就 4b-it / 12b-it / 27b-it 三支，与下面三条一一对上（HF 上其余
  // 命中全是社区 GGUF/mlx/量化副本，不是新型号）。这里的 value 是【用户本地加载的
  // 名字】而非 HF 全路径，所以自托管侧不受 HF 改名影响。
  models: [
    { label: "TranslateGemma 4B", value: "translategemma-4b-it" },
    { label: "TranslateGemma 12B", value: "translategemma-12b-it" },
    { label: "TranslateGemma 27B", value: "translategemma-27b-it" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region MiLMMT

const milmmt = {
  kind: "custom",
  category: "machine-translation",
  // Xiaomi's MiLMMT-46 — a Gemma3-12B derivative post-trained purely for
  // translation (arXiv 2608.10812). Same operational shape as translategemma
  // (self-hosted weights, greedy decoding, one segment per request), so it
  // shares localCompletionsTranslate in services/traditional.ts.
  //
  // ⚠ It is deliberately NOT an `llm` category service. Xiaomi state plainly
  // (huggingface.co/xiaomi-research/MiLMMT-46-12B-v1.0/discussions/1) that
  // post-training "largely stripped away" instruction-following: the model
  // "perceives [tags and instructions] as noise rather than commands".
  // System prompts, glossaries and context markers are not just unsupported,
  // they actively pollute the input — hence machine-translation category
  // (no context toggle), GLOSSARY_UNSUPPORTED, and a fixed prompt the user
  // cannot edit.
  label: "MiLMMT",
  docs: "https://huggingface.co/xiaomi-research/MiLMMT-46-12B-v1.0",
  // URL_IS_PRIMARY_CRED, empty by default — identical reasoning to
  // translategemma: users choose a runtime from RAW_PROMPT_RUNTIME_ENDPOINTS.
  //
  // No temperature field: the model card's only documented recipe is
  // greedy (temperature 0, top_k 1). The service hardcodes it so a runtime's
  // UI default (LM Studio ships 0.7-1.0) can't bleed in.
  defaults: { url: "", apiKey: "", model: "MiLMMT-46-4B-v1.0", batchSize: 10, delayTime: 200 },
  endpoints: [...RAW_PROMPT_RUNTIME_ENDPOINTS],
  // 4B is the default: it is the family's most-downloaded checkpoint by a
  // wide margin and the only one that fits comfortably on consumer VRAM
  // alongside a browser. 1B for CPU-only boxes, 12B for quality.
  // Only v1.0 is listed — v0.1 is the SFT-only ancestor this model supersedes.
  // xiaomi-research 名下 v1.0 就 1B / 4B / 12B 三支，与下面三条一致；v0.1 与
  // *-Pretrain 仍在但那是旧代与预训练权重（按"每族只留最新代 + 预训练底座不作翻译用"
  // 不收）。
  models: [
    { label: "MiLMMT-46 4B", value: "MiLMMT-46-4B-v1.0" },
    { label: "MiLMMT-46 1B", value: "MiLMMT-46-1B-v1.0" },
    { label: "MiLMMT-46 12B", value: "MiLMMT-46-12B-v1.0" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region DeepSeek

const deepseek = {
  kind: "openai-compat",
  thinkingProtocol: "deepseek",
  category: "llm",
  label: "DeepSeek",
  endpoint: "https://api.deepseek.com/chat/completions",
  defaultModel: "deepseek-flash",
  defaultTemperature: 0.7,
  docs: "https://api-docs.deepseek.com/",
  apiKeyUrl: "https://platform.deepseek.com/api_keys",
  defaultUseRelay: false,
  // 模型清单以带 key GET /v1/models 实拉为准：在册仅 deepseek-flash（由 V4.1 Flash 服务）
  // 与 deepseek-v4-pro 两条。
  //   - 参数生效规则：temperature 仅非思考态生效，思考态下被忽略；presence/frequency penalty
  //     已废弃不生效；deepseek-flash 的 top_p 仅思考模式生效（有效范围 0.95–1.0）。
  // 协议保留 Chat Completions：翻译只需文本往返，Responses API 与 Anthropic 兼容端点
  // 无额外缓存或预算优势（api-docs.deepseek.com/zh-cn/guides/responses_api/）。
  models: [
    { label: "DeepSeek Flash", value: "deepseek-flash", thinking: optional(LOW_HIGH_MAX) },
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro", thinking: optional(LOW_HIGH_MAX) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region OpenAI

const openai = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "OpenAI",
  endpoint: "https://api.openai.com/v1/chat/completions",
  defaultModel: "gpt-6-luna",
  // 无 defaultTemperature：GPT-5.x/6.x 全系为推理模型，拒绝非默认 temperature
  // (400 "Only the default (1) value is supported")。字段移除 → 请求不发、服务端默认生效。
  docs: "https://developers.openai.com/api/docs/guides/text",
  apiKeyUrl: "https://platform.openai.com/api-keys",
  defaultUseRelay: false,
  // 模型清单（developers.openai.com/api/docs/models，2026-11-23 复核）：
  //   6.3-astra 是新旗舰（与 6.2 Astra 的常规短上下文价格相同）；6.2-sol 是日常档、
  //   6.1-terra（视觉/电脑操作用的高效档）、6-luna（经济档，默认）。上一代 6-astra /
  //   6.1-sol 已从推荐列表与手填思考规则移除，不阻止用户自行输入旧 ID。
  models: [
    { label: "GPT-6.3 Astra", value: "gpt-6.3-astra", thinking: required(WITH_MAX) },
    { label: "GPT-6.2 Sol", value: "gpt-6.2-sol", thinking: required(WITH_MAX) },
    { label: "GPT-6.1 Terra", value: "gpt-6.1-terra", thinking: optional(WITH_MAX) },
    { label: "GPT-6 Luna", value: "gpt-6-luna", thinking: optional(WITH_MAX) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Claude

const claudeOptional = optional(WITH_MAX);

const claude = {
  kind: "custom",
  thinkingProtocol: "adaptive",
  category: "llm",
  label: "Claude",
  docs: "https://platform.claude.com/docs/en/home",
  apiKeyUrl: "https://platform.claude.com/keys/api-keys",
  // url 支持自建中转（转发到 api.anthropic.com/v1/messages 的自有代理）。
  // endpoints 声明官方地址以供 classifyEndpointUrl 识别。
  endpoints: [{ label: "Anthropic", url: "https://api.anthropic.com/v1/messages" }],
  // 无 temperature 字段：adaptive 世代全系拒绝非默认 temperature (400)，provider 级不发。
  defaults: { url: "", apiKey: "", model: "claude-sonnet-5-6", batchSize: 20, contextBatchSize: 3, contextWindow: 50, thinkingEffort: {}, useRelay: false },
  // 2026-12-24: official per-model pages and pricing list Opus 5.6 / Sonnet 5.6
  // at the same $4/$20 and $2/$10 per MTok as 5.5. Both are adaptive always-on;
  // Sonnet 5.6 no longer accepts between_tools. Keep the 5.5 policies manual
  // for saved IDs, rather than changing an existing user's request semantics.
  // Fable 5.2 and Haiku 5.5 remain the current models in their own tiers.
  models: [
    { label: "Claude Opus 5.6", value: "claude-opus-5-6", thinking: required(WITH_MAX) },
    { label: "Claude Sonnet 5.6", value: "claude-sonnet-5-6", thinking: required(WITH_MAX) },
    { label: "Claude Haiku 5.5", value: "claude-haiku-5-5", thinking: claudeOptional },
    { label: "Claude Fable 5.2", value: "claude-fable-5-2", thinking: required(WITH_MAX) },
    { selection: "manual", value: "claude-opus-5-5", thinking: required(WITH_MAX) },
    { selection: "manual", value: "claude-sonnet-5-5", thinking: { levels: WITH_MAX, off: "between_tools" } },
    { selection: "manual", value: "claude-opus-4-7", thinking: claudeOptional },
    { selection: "manual", value: "claude-opus-4-8", thinking: claudeOptional },
    { selection: "manual", value: "claude-opus-5", thinking: claudeOptional },
    { selection: "manual", value: "claude-sonnet-5", thinking: claudeOptional },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Gemini

// https://aistudio.google.com/docs/openai#thinking
type GeminiModel = ProviderModel & { openAILevels?: Levels };

export const gemini = {
  kind: "custom",
  thinkingProtocol: "gemini",
  category: "llm",
  label: "Gemini",
  docs: "https://aistudio.google.com/api-reference/generate-content",
  apiKeyUrl: "https://aistudio.google.com/app/api-keys",
  // 无 temperature 字段：Gemini 3.x 官方强烈建议保持默认值 1.0（<1.0 易循环退化）。
  defaults: { apiKey: "", model: "gemini-helium", batchSize: 20, contextBatchSize: 3, contextWindow: 50, thinkingEffort: {} },
  // 模型清单与思考控制（ai.google.dev/gemini-api/docs/thinking）：
  //   2026-11-30 按维护者决定撤下 Argon 和 3.8 Flash，默认改用 Hydrogen。
  //   antigravity.google/docs/models 公告这两支于 11 月 30 日从 Antigravity 移除；
  //   Gemini API 另行管理：Argon 2026-12-15 起停止向新项目开放，已有请求转发到 Carbon；
  //   不把 Antigravity 的移除日期当作 3.8 Flash 的 API 停服日期。
  //   2026-12-18 Gemini API changelog：gemini-helium 已 GA，免费及付费档都支持
  //   generateContent，接替 Hydrogen；标准美元输入/输出单价不变。
  //   Hydrogen 从预设撤下，但仍尊重已保存的型号。兼容接口的档位独立于原生接口。
  //   https://aistudio.google.com/docs/changelog#12-18-2026
  models: [
    { label: "Gemini 4 Carbon", value: "gemini-4-carbon", openAILevels: STANDARD, thinking: required(STANDARD) },
    { label: "Gemini 4 Neon", value: "gemini-4-neon", openAILevels: STANDARD, thinking: required(WITH_XHIGH) },
    { label: "Gemini Helium", value: "gemini-helium", openAILevels: ["minimal", ...STANDARD], thinking: required(["minimal", ...WITH_XHIGH]) },
    { label: "Gemini 3.5 Flash Lite", value: "gemini-3.5-flash-lite", openAILevels: STANDARD, thinking: required(["minimal", ...STANDARD]) },
    // 2026-11-30 https://gemma.ai/deployment/gemini-api/：原生 REST 支持这两支，minimal 关闭思考，high 开启。
    { label: "Gemma 4 31B", value: "gemma-4-31b-it", thinking: optional(["high"]) },
    { label: "Gemma 4 26B A4B", value: "gemma-4-26b-a4b-it", thinking: optional(["high"]) },
    { selection: "manual", value: "gemini-3.8-flash", thinking: required(STANDARD) },
    { selection: "manual", value: "gemini-3.6-flash", thinking: required(["minimal", ...STANDARD]) },
  ],
} satisfies CustomProviderSpec<GeminiModel | ManualModel>;

// #endregion

// #region Qwen AI Platform

// Independent Qwen AI Platform: region-bound credentials, never DashScope workspace hosts.
// Official regions and model-specific Chat API, independently verified 2026-12-24.
const QWEN_PLATFORM_ENDPOINTS = [
  { label: "Beijing (CN)", region: "cn-beijing" },
  { label: "Singapore", region: "ap-southeast-1" },
  { label: "Hong Kong", region: "cn-hongkong" },
  { label: "US (Virginia)", region: "us-east-1" },
  { label: "Germany (Frankfurt)", region: "eu-central-1" },
  { label: "Japan (Tokyo)", region: "ap-northeast-1" },
].map(({ label, region }) => ({ label, url: `https://${region}.maas.qianwenaiapi.com/compatible-mode/v1/chat/completions` }));
const qwenPlatformRegions = { variants: QWEN_PLATFORM_ENDPOINTS.slice(1).map(e => e.url) };
const qwenPlatform = {
  kind: "openai-compat",
  thinkingProtocol: "qwen",
  category: "llm",
  label: "Qwen AI Platform",
  endpoint: QWEN_PLATFORM_ENDPOINTS[0].url,
  defaultModel: "qwen3.8-flash",
  defaultTemperature: 0.7,
  docs: "https://platform.qianwenai.com/docs/api-reference/chat/openai-chat",
  apiKeyUrl: "https://platform.qianwenai.com/home/api-keys",
  defaultUseRelay: false,
  endpoints: QWEN_PLATFORM_ENDPOINTS,
  models: [
    { label: "Qwen4 Max", value: "qwen4-max", thinking: optional(["low", "high", "xhigh"], qwenPlatformRegions) },
    { label: "Qwen3.8 Max", value: "qwen3.8-max", thinking: optional(["low", "medium", "xhigh"], qwenPlatformRegions) },
    { label: "Qwen3.8 Flash", value: "qwen3.8-flash", thinking: optional(["low", "medium", "xhigh"], qwenPlatformRegions) },
    { selection: "manual", value: "qwen4-35b-a3b", thinking: optional(["low", "high", "xhigh"]) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Kimi (Moonshot)

const MOONSHOT_INTL = ["https://api.moonshot.ai/v1/chat/completions"];
const moonshotK3 = required(LOW_HIGH_MAX, { variants: MOONSHOT_INTL });

const moonshot = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "Kimi (Moonshot)",
  endpoint: "https://api.moonshot.cn/v1/chat/completions",
  // 2026-12-29: Flash is the lower-cost, lower-latency default for high-volume translation.
  defaultModel: "kimi-k3.2-flash",
  // 无 defaultTemperature：Kimi 推理模型服务端锁定参数，不发 temperature。
  docs: "https://platform.kimi.com/docs/models",
  apiKeyUrl: "https://platform.kimi.com/console/api-keys",
  defaultUseRelay: false,
  endpoints: [
    { label: "Mainland (CN)", url: "https://api.moonshot.cn/v1/chat/completions" },
    { label: "International", url: MOONSHOT_INTL[0], docs: "https://platform.kimi.ai/docs/models", apiKeyUrl: "https://platform.kimi.ai/console/api-keys" },
  ],
  // 模型清单与思考控制（platform.kimi.com/docs/guide/use-reasoning-effort.md）：
  //   K2 系列已退役清出清单；收录 K3 与接班档 K3.1 Pro，以及 2026-11-16 模型页复核到的
  //   同代高速版 K3.1 Pro HighSpeed（官方模型列表逐字：「Kimi K3.1 Pro 的高速版模型，
  //   约为 K3.1 Pro 的 2～3 倍速度」）—— 同等智能、同一套 reasoning_effort 契约。
  models: [
    // 2026-12-29: CN/INTL native Chat documents confirm five levels; thinking cannot be disabled.
    // The model-specific quickstart requires omitting fixed sampling parameters.
    { label: "Kimi K3.2 Flash", value: "kimi-k3.2-flash", thinking: required(WITH_MAX, { variants: MOONSHOT_INTL, fixedTemperature: true }) },
    { label: "Kimi K3.1 Pro", value: "kimi-k3.1-pro", thinking: moonshotK3 },
    { label: "Kimi K3.1 Pro HighSpeed", value: "kimi-k3.1-pro-highspeed", thinking: moonshotK3 },
    { label: "Kimi K3", value: "kimi-k3", thinking: moonshotK3 },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Doubao (Volcengine)

const doubao = {
  kind: "openai-compat",
  thinkingProtocol: "doubao",
  category: "llm",
  label: "Doubao (Volcengine)",
  endpoint: "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  defaultModel: "doubao-seed-2-1-turbo-260628",
  defaultTemperature: 0.7,
  docs: "https://docs.volcengine.com/docs/ark/model-list",
  apiKeyUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
  defaultUseRelay: false,
  endpoints: undefined,
  // 本条走火山方舟按量付费线（Coding Plan 订阅线属用途受限端点，独立作为 hidden volcengine 收录）。
  // 思考控制：带深度思考标签模型默认启用思考，关闭需显式发 thinking:{type:"disabled"}。
  // 模型清单（docs.volcengine.com/docs/ark/model-list 推荐模型层）：
  //   收录 2.1 代推荐款及 evolving 滚动别名。默认 2.1-turbo 性价比最优；
  //   lite-260915 配额高（RPM 30000），适合高并发批量任务。
  models: [
    { label: "Doubao Seed Evolving", value: "doubao-seed-evolving", thinking: optional(LOW_HIGH_MAX) },
    { label: "Doubao Seed 2.1 Pro", value: "doubao-seed-2-1-pro-260915", thinking: optional(STANDARD) },
    { label: "Doubao Seed 2.1 Lite", value: "doubao-seed-2-1-lite-260915", thinking: optional(STANDARD) },
    { label: "Doubao Seed 2.1 Turbo", value: "doubao-seed-2-1-turbo-260628", thinking: optional(STANDARD) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Xiaomi MiMo

const mimo = {
  kind: "openai-compat",
  thinkingProtocol: "thinking-type",
  category: "llm",
  label: "Xiaomi MiMo",
  endpoint: "https://api.xiaomimimo.com/v1/chat/completions",
  defaultModel: "mimo-v2.6-flash",
  defaultTemperature: 0.7,
  docs: "https://mimo.mi.com/docs/api/chat/openai-api",
  apiKeyUrl: "https://mimo.mi.com/platform/console/api-keys",
  defaultUseRelay: false,
  // 支持按量付费 (api.xiaomimimo.com, sk-*) 与通用 Token Plan 订阅 (token-plan-*, tp-*) 两类端点。
  endpoints: [
    { label: "Pay-as-you-go", url: "https://api.xiaomimimo.com/v1/chat/completions" },
    { label: "Token Plan (CN)", url: "https://token-plan-cn.xiaomimimo.com/v1/chat/completions", docs: "https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/quick-access", apiKeyUrl: "https://mimo.mi.com/platform/console/plan-manage" },
    { label: "Token Plan (Singapore)", url: "https://token-plan-sgp.xiaomimimo.com/v1/chat/completions", docs: "https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/quick-access", apiKeyUrl: "https://mimo.mi.com/platform/console/plan-manage" },
    { label: "Token Plan (Europe)", url: "https://token-plan-ams.xiaomimimo.com/v1/chat/completions", docs: "https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/quick-access", apiKeyUrl: "https://mimo.mi.com/platform/console/plan-manage" },
  ],
  // 思考控制：服务端默认开启思考，关闭显式发 thinking:{type:"disabled"}。
  // （Chat API 无 effort 档位，界面呈现二元 Off/On；思考态下锁定推荐参数）。
  // 模型清单：收录在售 v2.6 Flash 与 Pro 档（旧代 v2.5 已退役清出）。
  models: [
    { label: "MiMo V2.6 Flash", value: "mimo-v2.6-flash", thinking: toggle },
    { label: "MiMo V2.6 Pro", value: "mimo-v2.6-pro", thinking: toggle },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Zhipu GLM

const ZAI = ["https://api.z.ai/api/paas/v4/chat/completions"];
const zhipuGlm = required(LOW_HIGH_MAX, { variants: ZAI });

const zhipu = {
  kind: "openai-compat",
  thinkingProtocol: "zhipu",
  category: "llm",
  label: "Zhipu GLM",
  endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  // 2026-11-30 docs.bigmodel.cn/cn/guide/start/pricing：Flash 的输入、输出单价均为旗舰的十分之一。
  defaultModel: "glm-5.3-flash",
  defaultTemperature: 0.7,
  docs: "https://docs.bigmodel.cn/cn/guide/start/model-overview",
  apiKeyUrl: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
  defaultUseRelay: false,
  endpoints: [
    { label: "Mainland (CN)", url: "https://open.bigmodel.cn/api/paas/v4/chat/completions" },
    { label: "International (Z.ai)", url: ZAI[0], docs: "https://docs.z.ai/api-reference/llm/chat-completion", apiKeyUrl: "https://z.ai/manage-apikey/apikey-list" },
  ],
  // 思考控制（2026-12-10 复核 docs.bigmodel.cn/cn/guide/models/glm-5.4）：GLM-5.4 与 5.3 同形态，
  // 仅接受 thinking:{type:"enabled"}，用 reasoning_effort 调档；官方枚举仅 low/high/max，
  // 关闭态发最低档 low（省略则服务端默认 max 白耗 token；不接受 disabled 与 medium，发错即 400）。
  // UI 最低落到 Low，反映其不可真正关闭。
  // 模型清单（docs.bigmodel.cn/cn/guide/start/model-overview，2026-12-10 复核）：
  //   GLM-5.4（12-02 上线，旗舰）接替 GLM-5.3，两者同价 ¥8/¥28、同 1M 上下文/128K 输出；
  //   经济档仍是 5.3-Flash / 5.3-FlashX（官方暂无 5.4 Flash 线）。
  models: [
    { label: "GLM-5.4", value: "glm-5.4", thinking: zhipuGlm },
    { label: "GLM-5.3 Flash", value: "glm-5.3-flash", thinking: zhipuGlm },
    { label: "GLM-5.3 FlashX", value: "glm-5.3-flashx", thinking: zhipuGlm },
  ],
} satisfies CatalogProvider;

// #endregion

// #region MiniMax

const MINIMAX_INTL = ["https://api.minimax.io/v1/chat/completions"];
const MINIMAX_M4_REGIONS = [...MINIMAX_INTL, "https://api-us.minimax.io/v1/chat/completions"];
const minimaxThinking = (variants: readonly string[]) => required(WITH_MAX, { variants, fixedTemperature: true });
const minimaxM4 = minimaxThinking(MINIMAX_M4_REGIONS);

const minimax = {
  kind: "openai-compat",
  thinkingProtocol: "minimax",
  category: "llm",
  label: "MiniMax",
  endpoint: "https://api.minimax.cn/v1/chat/completions",
  defaultModel: "MiniMax-M3.1-Flash",
  defaultTemperature: 0.7,
  docs: "https://platform.minimax.cn/docs/api-reference/text-chat-openai",
  apiKeyUrl: "https://platform.minimax.cn/console/keys",
  defaultUseRelay: false,
  endpoints: [
    { label: "Mainland (CN)", url: "https://api.minimax.cn/v1/chat/completions" },
    { label: "International", url: MINIMAX_INTL[0], docs: "https://platform.minimax.io/docs/api-reference/text-chat-openai", apiKeyUrl: "https://platform.minimax.io/console/keys" },
  ],
  // Old clients may still send the legacy host to the Worker. It is no longer a preset.
  relayAdditionalEndpoints: ["https://api.minimaxi.com/v1/chat/completions"],
  // 定价比对（同用量 1M 输入 + 1M 输出，不含思考 token）：M3.1 Flash CN ¥1/¥4（IO $0.15/$0.60），M4 CN ¥5/¥20（IO $0.80/$3.10，5 倍），故默认维持 M3.1 Flash。
  models: [
    { label: "MiniMax M3.1 Flash", value: "MiniMax-M3.1-Flash", thinking: minimaxThinking(MINIMAX_INTL) },
    { label: "MiniMax M4", value: "MiniMax-M4", thinking: minimaxM4 },
    { selection: "manual", value: "MiniMax-M4-Highspeed", thinking: minimaxM4 },
  ],
} satisfies CatalogProvider;

// #endregion

// #region StepFun (阶跃星辰)

const stepfun = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "StepFun (阶跃星辰)",
  endpoint: "https://api.stepfun.com/v1/chat/completions",
  defaultModel: "step-3.5-flash",
  defaultTemperature: 0.7,
  // 官方文档仅提供中文，路径写入口终点 /list。
  docs: "https://platform.stepfun.com/docs/zh/guides/models/list",
  apiKeyUrl: "https://platform.stepfun.com/interface-key",
  defaultUseRelay: false,
  // 默认选用 step-3.5-flash（纯语言推理，¥0.7/¥2.1，性价比较高）；step-3.7-flash 为多模态推理档。
  // 2026-12-10 复核 platform.stepfun.com 模型列表：Step 5 已 GA（1M 上下文、¥7/¥20、支持
  // low/medium/high/xhigh/max 推理档），收旗舰 step-5；三支可调档模型关闭态均发最低档 low
  //（官方全篇无 none/disabled）。Step 3.5 Flash 仅 low/high，见 guides/developer/reasoning.md。
  // step-5-preview（滚动 preview）与语音/视觉模型（StepAudio、Step-1o Turbo Vision）不收录。
  models: [
    { label: "Step 3.5 Flash", value: "step-3.5-flash", thinking: required(["low", "high"]) },
    { label: "Step 3.7 Flash", value: "step-3.7-flash", thinking: required(STANDARD) },
    { label: "Step 5", value: "step-5", thinking: required(WITH_MAX) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Baidu ERNIE (Qianfan)

const qianfan = {
  kind: "openai-compat",
  thinkingProtocol: "qianfan",
  category: "llm",
  label: "Baidu ERNIE (Qianfan)",
  endpoint: "https://qianfan.baidubce.com/v2/chat/completions",
  defaultModel: "ernie-5.1",
  defaultTemperature: 0.7,
  // 指向模型列表页（model 入参权威来源）：https://cloud.baidu.com/doc/qianfan/s/rmh4stp0j
  docs: "https://cloud.baidu.com/doc/qianfan/s/rmh4stp0j",
  apiKeyUrl: "https://console.bce.baidu.com/iam/#/iam/apikey/list",
  defaultUseRelay: false,
  // https://cloud.baidu.com/doc/qianfan-api/s/5mwsodmx3 — enable_thinking
  models: [{ label: "ERNIE 5.1", value: "ernie-5.1", thinking: toggle }],
} satisfies CatalogProvider;

// #endregion

// #region Mistral

const mistral = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "Mistral",
  endpoint: "https://api.mistral.ai/v1/chat/completions",
  // 默认 Small 4：相比 Medium 3.5 更经济且针对效率优化。
  defaultModel: "mistral-small-latest",
  defaultTemperature: 0.7,
  docs: "https://docs.mistral.ai/api",
  apiKeyUrl: "https://console.mistral.ai/api-keys",
  defaultUseRelay: false,
  // 模型 ID 严格对齐模型卡「API names」行（如 mistral-small-latest、ministral-14b-2512）。
  // 可调推理支持 high | none（二元档位）。
  // Mistral reasoning cookbook 明列该 Ministral ID 为非推理示例。
  // Preview 状态的 Large 4 及已弃用/过期的 Medium 3.5 不收录。
  models: [
    { label: "Mistral Small 4", value: "mistral-small-latest", thinking: optional(["high"]) },
    { label: "Ministral 3 14B", value: "ministral-14b-2512", thinking: unsupported },
    { selection: "manual", value: "mistral-large-4-0", thinking: required(STANDARD) },
    { selection: "manual", value: "zai-glm-5-3", thinking: required(LOW_HIGH_MAX) },
    { selection: "manual", value: "zai-glm-5-3-flash", thinking: required(LOW_HIGH_MAX) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region xAI (Grok)

const GROK_LEGACY = "https://api.x.ai/v1/chat/completions";
const GROK_OFFICIAL = ["https://api.grok.com/v1/chat/completions", "https://us.api.grok.com/v1/chat/completions"] as const;
const grokThinking = (levels: Levels) => required(levels, { variants: [GROK_LEGACY, ...GROK_OFFICIAL] });

const grok = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "xAI (Grok)",
  endpoint: GROK_OFFICIAL[0],
  endpoints: [
    { label: "Global", url: GROK_OFFICIAL[0] },
    { label: "United States", url: GROK_OFFICIAL[1] },
    { label: "Global (Legacy)", url: GROK_LEGACY },
  ],
  defaultModel: "grok-4.7",
  defaultTemperature: 0.7,
  docs: "https://docs.grok.com/developers/rest-api-reference/inference",
  apiKeyUrl: "https://console.x.ai/",
  defaultUseRelay: false,
  // Grok 4.7 为当前 frontier 旗舰档。旧世代（grok-4.20、grok-4.3 等）不收录。
  models: [
    { label: "Grok 4.7", value: "grok-4.7", thinking: grokThinking(WITH_XHIGH) },
    { selection: "manual", value: "grok-4.6", thinking: grokThinking(WITH_XHIGH) },
    { selection: "manual", value: "grok-4.5", thinking: grokThinking(STANDARD) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Cohere

const cohere = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "llm",
  label: "Cohere",
  endpoint: "https://api.cohere.ai/compatibility/v1/chat/completions",
  defaultModel: "command-a-plus-05-2026",
  defaultTemperature: 0.7,
  docs: "https://docs.cohere.com/docs/compatibility-api",
  apiKeyUrl: "https://dashboard.cohere.com/api-keys",
  defaultUseRelay: false,
  // Command A 系列服务端默认开启 thinking。
  // compatibility 端点通过 reasoning_effort 暴露开关，仅支持 "none" 与 "high" 两档。
  // 标 thinking: true 确保关闭态显式发送 "none" 关闭思考。
  // 专有翻译模型 command-a-translate 按通用 AI provider 规则不收录。
  models: [
    { label: "Command A Plus", value: "command-a-plus-05-2026", thinking: optional(["high"]) },
    { label: "Command A Reasoning", value: "command-a-reasoning-08-2025", thinking: optional(["high"]) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region YandexGPT (AI Studio)

const yandex = {
  kind: "custom",
  category: "llm",
  label: "YandexGPT (AI Studio)",
  // Yandex AI Studio OpenAI 兼容接口（ai.api.cloud.yandex.net/v1）不返回 CORS 头，
  // 浏览器直连会失败，故 useRelay 默认开启（用户亦可自选直连或配置自有代理）。
  // 模型 ID 格式为租户专属 URI：gpt://<folder_id>/<model>/latest，故需独立配置 folderId。
  docs: "https://aistudio.yandex.ru/en/docs/ai-studio/operations/generation/completions-basic",
  apiKeyUrl: "https://aistudio.yandex.ru/platform/folders/",
  // Current Chat API per official FAQ; legacy host still challenges for auth.
  // Do not switch to the separate subscription endpoint (different billing).
  endpoints: [
    { label: "Yandex AI Studio", url: "https://ai.api.cloud.yandex.net/v1/chat/completions" },
    { label: "Yandex Cloud (Legacy)", url: "https://llm.api.cloud.yandex.net/v1/chat/completions" },
  ],
  defaults: { url: "", apiKey: "", folderId: "", model: "yandexgpt-5.1", temperature: 0.7, batchSize: 20, contextBatchSize: 3, contextWindow: 50, useRelay: true },
  // 模型依据官方「Common instance models」列表。已停服/过期的旧型号（yandexgpt-5-lite、deepseek-v4-flash、gpt-oss 等）不收录。
  // 目前保持不打标 thinking：services/llm.ts 暂无 yandex 的 thinking builder，且官方清单未提供逐模型的推理档位字段。
  models: [
    { label: "YandexGPT Pro 5.1", value: "yandexgpt-5.1" },
    { label: "YandexGPT Pro 5", value: "yandexgpt-5-pro" },
    { label: "Alice AI LLM", value: "aliceai-llm" },
    { label: "Alice AI LLM Flash", value: "aliceai-llm-flash" },
    { label: "DeepSeek V4.1 Flash", value: "deepseek-v4.1-flash" },
    { label: "Qwen4 35B A3B", value: "qwen4-35b-a3b" },
    { label: "Qwen3.6 35B", value: "qwen3.6-35b-a3b" },
    { label: "GLM-5.4", value: "glm-5.4" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region OpenRouter

const openrouter = {
  kind: "openai-compat",
  thinkingProtocol: "openrouter",
  category: "aggregator",
  label: "OpenRouter",
  endpoint: "https://openrouter.ai/api/v1/chat/completions",
  // 免费档（:free）可用性以 GET /api/v1/models/{slug}/endpoints 且 status=0 供应方数大于 0 为准。
  // 2026-12-19: Nemotron's sole free route was unhealthy in repeated public
  // checks; use the healthy zero-priced Gemma route for new configs only.
  defaultModel: "google/gemma-4-26b-a4b-it:free",
  defaultTemperature: 0.7,
  docs: "https://openrouter.ai/docs/guides/best-practices/reasoning-tokens",
  apiKeyUrl: "https://openrouter.ai/settings/keys",
  defaultUseRelay: false,
  extraHeaders: { "HTTP-Referer": "https://aishort.top", "X-Title": "AIShort" },
  // 选型依据：周榜前列主流旗舰与可用免费档。
  models: [
    // OpenRouter's pinned 1214 ID differs in price from the existing alias.
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek/deepseek-v4.1-flash-1214", thinking: optional(LOW_HIGH_MAX) },
    { label: "DeepSeek V4.1 Flash", value: "deepseek/deepseek-v4.1-flash", thinking: optional(LOW_HIGH_MAX) },
    // OpenRouter: tencent/hy3 has no routed endpoints (2026-12-19); saved model IDs are not rewritten.
    // 5.6 is available via healthy Chat routes, at the same base prices as 5.5.
    { label: "Claude Sonnet 5.6", value: "anthropic/claude-sonnet-5.6", thinking: required(WITH_MAX) },
    { label: "Claude Opus 5.6", value: "anthropic/claude-opus-5.6", thinking: required(WITH_MAX) },
    { label: "Gemini 3.8 Flash", value: "google/gemini-3.8-flash", thinking: required(STANDARD) },
    { label: "Gemini 4 Carbon", value: "google/gemini-4-carbon", thinking: required(STANDARD) },
    // 2026-11-30 openrouter.ai/api/v1/models：mandatory=true，支持 low/medium/high/xhigh。
    { label: "Gemini Helium", value: "google/gemini-helium", thinking: required(["minimal", ...WITH_XHIGH]) },
    { label: "Qwen4 Max", value: "qwen/qwen4-max", thinking: optional(["low", "high", "xhigh"]) },
    { label: "GPT-6.3 Astra", value: "openai/gpt-6.3-astra", thinking: required(WITH_MAX) },
    { label: "GPT-6 Luna", value: "openai/gpt-6-luna", thinking: optional(WITH_MAX) },
    { label: "GLM-5.3", value: "z-ai/glm-5.3", thinking: required(LOW_HIGH_MAX) },
    { label: "Grok 4.7", value: "x-ai/grok-4.7", thinking: required(WITH_XHIGH) },
    { label: "Kimi K3", value: "moonshotai/kimi-k3", thinking: optional(LOW_HIGH_MAX) },
    { label: "Kimi K3.1 Pro", value: "moonshotai/kimi-k3.1-pro", thinking: optional(LOW_HIGH_MAX) },
    { label: "Nemotron 3.5 Lightning (free)", value: "nvidia/nemotron-3.5-lightning:free", thinking: toggle },
    { label: "Gemma 4 26B A4B (free)", value: "google/gemma-4-26b-a4b-it:free", thinking: toggle },
    { label: "MiniMax M4", value: "minimax/minimax-m4", thinking: required(WITH_MAX) },
    // GLM-5.4（12-02 上线）mandatory=true、[max,high,low]，与 5.3 同表。
    { label: "GLM-5.4", value: "z-ai/glm-5.4", thinking: required(LOW_HIGH_MAX) },
    { selection: "manual", value: "anthropic/claude-sonnet-5", thinking: optional(WITH_MAX) },
    { selection: "manual", value: "anthropic/claude-sonnet-5.5", thinking: required(WITH_MAX) },
    { selection: "manual", value: "anthropic/claude-opus-5.5", thinking: required(WITH_MAX) },
    { selection: "blocked", value: "minimax/minimax-m3" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Alibaba Bailian

const QWEN_HK = "https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const beijingSingapore = { variants: [QWEN_SG], workspaceRegions: ["cn-beijing", "ap-southeast-1"] };
const dashScope = {
  variants: [QWEN_SG, QWEN_US, QWEN_HK],
  workspaceRegions: [...beijingSingapore.workspaceRegions, "us-east-1", "cn-hongkong", "eu-central-1", "ap-northeast-1"],
};
const qwen4 = optional(["low", "high", "xhigh"], dashScope);
const qwen38 = optional(["low", "medium", "xhigh"], dashScope);

const bailian = {
  kind: "openai-compat",
  thinkingProtocol: "qwen",
  category: "aggregator",
  label: "Alibaba Bailian",
  endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  defaultModel: "qwen3.8-flash",
  defaultTemperature: 0.7,
  docs: "https://help.aliyun.com/model-studio/qwen-api-via-openai-chat-completions",
  apiKeyUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key",
  defaultUseRelay: false,
  endpoints: [
    { label: "Mainland (CN)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" },
    { label: "International", url: QWEN_SG },
    { label: "US", url: QWEN_US },
    { label: "Hong Kong", url: QWEN_HK },
  ],
  models: [
    { label: "Qwen4 Max", value: "qwen4-max", thinking: qwen4 },
    { label: "Qwen3.8 Max", value: "qwen3.8-max", thinking: qwen38 },
    { label: "Qwen3.8 Flash", value: "qwen3.8-flash", thinking: qwen38 },
    { selection: "manual", value: "qwen4-35b-a3b", thinking: qwen4 },
    { selection: "manual", value: "qwen3.8-2.4t-a95b", thinking: required(["low", "medium", "xhigh"], beijingSingapore) },
    { selection: "manual", value: "qwen3.8-27b", thinking: optional(["low", "medium", "xhigh"], beijingSingapore) },
    { selection: "manual", value: "kimi-k3.1-pro", thinking: optional([...STANDARD, "max"], { ...dashScope, fixedTemperature: true }) },
    { selection: "manual", value: "deepseek-v4.1-flash", thinking: optional(LOW_HIGH_MAX, dashScope) },
    { selection: "manual", value: "glm-5.4", thinking: required(LOW_HIGH_MAX, dashScope) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region TokenHub (Tencent)

const TOKENHUB_SG = "https://tokenhub-intl.tencentmaas.com/v1/chat/completions";
const TOKENHUB_CN = ["https://tokenhub.tencentmaas.cn/v1/chat/completions"];
const TOKENHUB_BOTH = [...TOKENHUB_CN, TOKENHUB_SG, "https://tokenhub-intl.tencentmaas.cn/v1/chat/completions"];
const tokenHub = {
  hy4: optional(["high"], { protocol: "hunyuan", variants: TOKENHUB_BOTH }),
  deepSeekBoth: optional(LOW_HIGH_MAX, { variants: TOKENHUB_BOTH }),
  deepSeekChina: optional(LOW_HIGH_MAX, { variants: TOKENHUB_CN }),
  glm: required(LOW_HIGH_MAX, { variants: TOKENHUB_BOTH }),
  kimi: required(LOW_HIGH_MAX, { variants: TOKENHUB_BOTH, fixedTemperature: true }),
  toggle: { ...toggle, protocol: "thinking-type", variants: TOKENHUB_BOTH } as const,
  glm52: optional(["high", "max"], { variants: TOKENHUB_BOTH }),
};

const tokenhub = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "TokenHub (Tencent)",
  endpoint: "https://tokenhub.tencentmaas.com/v1/chat/completions",
  // 2026-11-30 cloud.tencent.com/document/product/1823/130055：Hy4 Flash 输入、输出单价均为 Hy3 的一半。
  defaultModel: "hy4-flash",
  defaultTemperature: 0.7,
  // ⚠ 调用前必须在控制台「在线推理」页面开通相应模型（开启免费体验或后付费），
  // 否则即使 API Key 有效也会返回 400 gateway_error 401006（服务 ID 不存在或不匹配）。
  docs: "https://cloud.tencent.com/document/product/1823/130079",
  apiKeyUrl: "https://console.cloud.tencent.com/tokenhub/apikey",
  // 上游 OPTIONS 预检返回 405 且缺少 CORS 响应头，浏览器直连会被拦截，默认开启 relay。
  defaultUseRelay: true,
  // API Key 分地域（Mainland 与 International 密钥不互通）。
  endpoints: [
    { label: "Mainland (CN)", url: "https://tokenhub.tencentmaas.com/v1/chat/completions" },
    { label: "International", url: TOKENHUB_SG },
  ],
  // 模型列表依据 TokenHub 在册模型表（document/product/1823/130051，2026-11-16 复核：
  // 页面更新时间 2026-11-16 12:15）。混元专用翻译模型（hy-mt2-*）因 8k 上下文/4k I/O
  // 限制不适合本通用管线，不予收录。
  // ⚠ 2026-11-16 按判据④撤下 hy4-preview：该表逐字写「Hy4 preview（2026-12-07下线）
  //   hy4-preview」，不再等它归零；同批上位的 Hy4 / Hy4 flash 一并收录（130051 能力列
  //   均为「深度思考（保留式思考）」，130079 协议表两支都吃 chat/completions）。
  // - minimax-m4 固定开启，step-5 暂未验证。两者都不发送思考字段。
  models: [
    { label: "Hunyuan hy4 Flash", value: "hy4-flash", thinking: tokenHub.hy4 },
    { label: "Hunyuan hy4", value: "hy4", thinking: tokenHub.hy4 },
    // Official TokenHub pricing lists the 1214 release alongside the old ID.
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-v4.1-flash-1214", thinking: tokenHub.deepSeekBoth },
    { label: "DeepSeek V4.1 Flash", value: "deepseek-v4.1-flash", thinking: tokenHub.deepSeekBoth },
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro", thinking: tokenHub.deepSeekChina },
    { label: "GLM-5.4", value: "glm-5.4", thinking: tokenHub.glm },
    { label: "Kimi K3", value: "kimi-k3", thinking: tokenHub.kimi },
    { label: "Kimi K3.1 Pro", value: "kimi-k3.1-pro", thinking: tokenHub.kimi },
    { label: "MiniMax M4", value: "minimax-m4", thinking: { ...fixed, variants: TOKENHUB_BOTH } },
    { label: "Step 5", value: "step-5" },
    { label: "MiMo V2.6 Pro", value: "mimo-v2.6-pro", thinking: tokenHub.toggle },
    { selection: "manual", value: "kimi-k3.1-pro-highspeed", thinking: tokenHub.kimi },
    { selection: "manual", value: "kimi-k2.8-preview", thinking: tokenHub.kimi },
    { selection: "manual", value: "glm-5.3", thinking: tokenHub.glm },
    { selection: "manual", value: "glm-5.3-flash", thinking: tokenHub.glm },
    { selection: "manual", value: "glm-5.3-flashx", thinking: tokenHub.glm },
    { selection: "manual", value: "mimo-v2.6-flash", thinking: tokenHub.toggle },
    { selection: "manual", value: "deepseek-v4.1-flash-1017", thinking: tokenHub.deepSeekBoth },
    { selection: "manual", value: "glm-5.2", thinking: tokenHub.glm52 },
  ],
} satisfies CatalogProvider;

// #endregion

// #region SiliconFlow

const siliconflow = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "SiliconFlow",
  endpoint: "https://api.siliconflow.cn/v1/chat/completions",
  defaultModel: "deepseek-ai/DeepSeek-V4-Flash",
  defaultTemperature: 0.7,
  docs: "https://docs.siliconflow.cn/docs/api/chat-completions-post",
  apiKeyUrl: "https://cloud.siliconflow.cn/me/account/ak",
  defaultUseRelay: false,
  // 模型列表依据线上实拉目录。
  // 已下架或仅在 Pro 专属通道提供的旧型号已清理。
  models: [
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-ai/DeepSeek-V4.1-Flash" },
    { label: "DeepSeek V4 Flash", value: "deepseek-ai/DeepSeek-V4-Flash", thinking: required(["high", "max"]) },
    { label: "DeepSeek V4 Pro", value: "deepseek-ai/DeepSeek-V4-Pro" },
    { label: "GLM-5.3", value: "zai-org/GLM-5.3" },
    { label: "Qwen3.8 27B", value: "Qwen/Qwen3.8-27B" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region OpenCode Console / Go

const consoleChat = ["https://opencode.ai/inference/openai/v1/chat/completions", "https://opencode.ai/zen/v1/chat/completions"] as const;
const goChat = ["https://opencode.ai/inference/go/openai/v1/chat/completions", "https://opencode.ai/zen/go/v1/chat/completions"] as const;
function openCodeEffort(variants: readonly string[]) {
  return (levels: Levels, fixedTemperature = false) =>
    auto(levels, { variants, fixedTemperature });
}
const consoleEffort = openCodeEffort(consoleChat);
const goEffort = openCodeEffort(goChat);
const goHy4 = optional(["high"], { variants: goChat });

const opencodeZen = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "OpenCode Console",
  endpoint: consoleChat[0],
  relayAdditionalEndpoints: consoleChat.slice(1),
  // 保留旧 provider key 和 Zen 地址，兼容已发布客户端与明确保存的旧端点。
  // 计费为 Console 账户充值余额（按量计费），与按月订阅的 Go 分为独立 provider。
  // 必须填 API Key：上游外部客户端匿名请求已被拦截（免费档回 403 FreeTierError，需在官方客户端内使用）。
  // 默认选用 deepseek-v4.1-flash（2026-12-24 $0.12/$0.48 每百万 token，仍为低成本纯文本档）。
  defaultModel: "deepseek-v4.1-flash",
  defaultTemperature: 0.7,
  docs: "https://opencode.ai/docs/console/models/",
  apiKeyUrl: "https://opencode.ai/console/account",
  // 上游不发 CORS 头且 OPTIONS 预检返回 404，浏览器直连不可用，默认开启 relay。
  defaultUseRelay: true,
  // Free-tier chat models are OpenCode-client only, even with a Console API key.
  // https://opencode.ai/docs/console/harnesses
  models: [
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-v4.1-flash", thinking: consoleEffort(LOW_HIGH_MAX) },
    { label: "GLM 5.3 Flash", value: "glm-5.3-flash", thinking: consoleEffort(LOW_HIGH_MAX) },
    // Current Chat catalog: M3.1 Flash $0.15/$0.60, half the price of M3.
    { label: "MiniMax M3.1 Flash", value: "minimax-m3.1-flash", thinking: consoleEffort(WITH_MAX) },
    { label: "Hy4", value: "hy4", thinking: optional(["high"], { variants: consoleChat }) },
    { label: "GLM 5.3", value: "glm-5.3", thinking: consoleEffort(LOW_HIGH_MAX) },
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro", thinking: consoleEffort(["high", "max"]) },
    { label: "Kimi K3", value: "kimi-k3", thinking: consoleEffort(LOW_HIGH_MAX, true) },
    // 2026-12-10 复核官方协议表（opencode.ai/docs/console/models）：kimi-k3.1-pro、
    // qwen3.8-max 均映射 openai/v1/chat/completions，收；gemini-4-argon 走
    // generate-content/interactions，不属本通路，不收。
    { label: "Kimi K3.1 Pro", value: "kimi-k3.1-pro", thinking: consoleEffort(LOW_HIGH_MAX, true) },
    { label: "Qwen3.8 Max", value: "qwen3.8-max", thinking: consoleEffort(["low", "medium", "xhigh"]) },
    { selection: "blocked", value: "qwen3.8-flash" },
    { selection: "blocked", value: "qwen3.6-plus" },
  ],
} satisfies CatalogProvider;

const opencodeGo = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "OpenCode Go",
  endpoint: goChat[0],
  relayAdditionalEndpoints: goChat.slice(1),
  // 计费为 OpenCode Go 按月订阅额度（Go / Go Plus / Go Teams），账号体系与 Console 相同但配额与 SKU 独立。
  // 独立条目理由：不同的可用模型集合、不同默认模型、且需专属请求头（User-Agent 与 x-opencode-session）。
  // 默认选用 mimo-v2.6-flash：输入、输出与提示缓存读取价格综合最低，限额档最高。
  defaultModel: "mimo-v2.6-flash",
  defaultTemperature: 0.7,
  docs: "https://opencode.ai/docs/console/go/",
  apiKeyUrl: "https://opencode.ai/console/account",
  // 与 Console 同 host，无 CORS 支持，浏览器环境默认开启 relay。
  defaultUseRelay: true,
  // 官方要求识别客户端标识，避免通用 HTTP 库名称被拦截（已纳入 Worker FORWARDED_HEADERS 白名单）。
  extraHeaders: { "User-Agent": "subtitle-translator" },
  // 官方硬性要求的会话头，缺少会导致 400 MissingSessionID 并影响 prompt caching 优化。
  sessionHeader: "x-opencode-session",
  // 2026-11-16 官方目录复核（+2 条 chat 协议）：hy4-flash-free（免费档）与 hy4（2026-11-04
  // 发布的 GA 款，官方协议表指向 openai/v1/chat/completions）；同批新增的 qwen4-max
  // 【不收】—— 官方 go 协议表把它映射到 anthropic/v1/messages，我们的通路是 chat/completions。
  // minimax-m3.1-flash（chat 协议、M3 的接班档）一并补入。
  // 2026-11-23 复核：Console 退役表列「LongCat-2.0 | November 22, 2026」，
  // Go 官方 /inference/go/v1/models 也已移除 longcat-2.0，撤下该档。
  // 2026-12-01 复核：Go 的免 Key 目录已移除 hy4-flash-free，Console 目录仍列该 ID。
  // 2026-12-10 复核 /inference/go/v1/models：hy3 已从目录移除；minimax-m3 的 catalog 协议
  // 只剩 anthropic/messages（本通路是 chat/completions），两者撤下（M3.1 Flash 仍是 chat）。
  // 同批补入 hy4-flash（0.07/0.281）、minimax-m4（0.8/3.1）、step-5（1/2.7）与 glm-5.4
  //（1.4/4.4，与 glm-5.3 同价换代）。
  models: [
    // Contributor ID is absent from both current and legacy Go catalogs and the
    // current plan table. Do not recommend it to new users; manual entry remains.
    { label: "Kimi K3.2 Flash", value: "kimi-k3.2-flash", thinking: goEffort(LOW_HIGH_MAX, true) },
    { label: "MiMo V2.6 Flash", value: "mimo-v2.6-flash" },
    { label: "Hy4 Flash", value: "hy4-flash", thinking: goHy4 },
    { label: "Hy4", value: "hy4", thinking: goHy4 },
    { label: "GLM 5.3 Flash", value: "glm-5.3-flash", thinking: goEffort(LOW_HIGH_MAX) },
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-v4.1-flash", thinking: goEffort(LOW_HIGH_MAX) },
    { label: "MiniMax M3.1 Flash", value: "minimax-m3.1-flash", thinking: goEffort(WITH_MAX) },
    { label: "MiniMax M4", value: "minimax-m4", thinking: goEffort(WITH_MAX, true) },
    { label: "MiMo V2.6 Pro", value: "mimo-v2.6-pro" },
    { label: "Step 5", value: "step-5", thinking: goEffort(WITH_MAX) },
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro", thinking: goEffort(["high", "max"]) },
    { label: "GLM 5.4", value: "glm-5.4", thinking: goEffort(LOW_HIGH_MAX) },
    { label: "Kimi K3", value: "kimi-k3", thinking: { ...fixed, variants: goChat, fixedTemperature: true } },
    { label: "Kimi K3.1 Pro", value: "kimi-k3.1-pro", thinking: goEffort(LOW_HIGH_MAX, true) },
    { selection: "blocked", value: "qwen3.8-flash" },
    { selection: "blocked", value: "qwen3.7-plus" },
    { selection: "blocked", value: "qwen3.8-max" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Groq

const groq = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "Groq",
  endpoint: "https://api.groq.com/openai/v1/chat/completions",
  defaultModel: "openai/gpt-oss-20b",
  defaultTemperature: 0.7,
  docs: "https://console.groq.com/docs/text-chat",
  apiKeyUrl: "https://console.groq.com/keys",
  defaultUseRelay: false,
  // 选型依据：官方 production 模型列表，排除 preview 及 Enterprise 专属档。
  // gpt-oss 系列支持 reasoning_effort，枚举为 low/medium/high（无 none 选项）。
  // 官方不支持关闭思考，关闭态由 resolveThinkingPolicy 发最低档 low。
  models: [
    { label: "GPT-OSS 20B", value: "openai/gpt-oss-20b", thinking: required(STANDARD) },
    { label: "GPT-OSS 120B", value: "openai/gpt-oss-120b", thinking: required(STANDARD) },
    { selection: "manual", value: "qwen/qwen3.8-27b", thinking: optional(STANDARD) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Cerebras

const cerebras = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "Cerebras",
  endpoint: "https://api.cerebras.ai/v1/chat/completions",
  defaultModel: "gpt-oss-120b",
  defaultTemperature: 0.7,
  docs: "https://inference-docs.cerebras.ai/models/overview",
  apiKeyUrl: "https://cloud.cerebras.ai/",
  defaultUseRelay: false,
  // 收录特点：极高推理吞吐（~3000 tokens/s）。
  // 清单依据公开端点免 key 实拉（api.cerebras.ai/public/v1/models）。
  // gpt-oss-120b: reasoning_effort 支持 low/medium/high（无 none，关闭态发 low）。
  // qwen-3.8-27b: 支持设置 reasoning_effort 为 none 禁用思考，走 reasoningEffortOrNone。
  models: [
    { label: "GPT-OSS 120B", value: "gpt-oss-120b", thinking: required(STANDARD) },
    { label: "Qwen 3.8 27B", value: "qwen-3.8-27b", thinking: optional(STANDARD) },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Nvidia NIM

// The hosted NIM endpoint has its own schemas. Keep the direct client and
// the built-in proxy on the same exact IDs, effort enums and budget limits.
const hosted = ["https://integrate.api.nvidia.com/v1/chat/completions"];

export const nvidia = {
  kind: "custom",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "Nvidia NIM",
  docs: "https://build.nvidia.com/explore/discover",
  apiKeyUrl: "https://build.nvidia.com/",
  defaults: { url: "", apiKey: "", model: "nvidia/nemotron-3.5-lightning-30b-a3b", temperature: 0.7, thinkingEffort: {}, batchSize: 20, contextBatchSize: 3, contextWindow: 50 },
  // 模型 ID 以 integrate.api.nvidia.com/v1/models 免 key 实拉为准（展示页 slug 与 API ID 不完全相同）。
  // 选品规则：从公共免费端点池（nimType=nim_type_preview）中精选高质量主流文本对话模型。
  // ⚠ 2026-11-16 实拉：目录只剩 33 条（2026-11-11 还有 84 条，NVIDIA 本轮清掉 51 条旧型号）。
  //   在册的 google/diffusiongemma-26b-a4b-it 与 meta/llama-3.2-90b-vision-instruct 已不在
  //   目录里（前者连 build.nvidia.com 的免费端点页也撤了；后者展示页还挂着卡片，但 API
  //   目录没有 = 打过去 404）⇒ 按条目自己写的判据撤下。models[] 只是下拉候选不是白名单，
  //   真还活着的 id 用户手填即可回来。
  // ⚠ 2026-11-23 实拉：目录仍是 33 条，但换了两支 —— deepseek-ai/deepseek-v4.1-flash
  //   （旧默认）与 openai/gpt-oss-20b 被移出目录，moonshotai/kimi-k3.1-pro（1M 上下文、
  //   目录标 supports_thinking）与 fastino/gliner2-pii 进入。默认模型必须换：原默认已 404。
  //   新默认选 nvidia/nemotron-3.5-lightning-30b-a3b（目录内、免费端点、轻量快档 ——
  //   翻译是高频批量场景，优先延迟；要更强档可切 super-vl-120b / ultra-550b）。
  // 2026-11-30 复核 NVIDIA /v1/models：Lightning 仍在列，Gemma 4 31B 已从托管目录移除。
  models: [
    { label: "Nemotron 3 Ultra 550B", value: "nvidia/nemotron-3-ultra-550b-a55b", thinking: optional(["medium", "high"], { variants: hosted }) },
    { label: "Nemotron 3.5 Super VL 120B", value: "nvidia/nemotron-3.5-super-vl-120b-a12b", thinking: optional(["low", "high"], { variants: hosted }) },
    { label: "Nemotron 3.5 Lightning 30B", value: "nvidia/nemotron-3.5-lightning-30b-a3b" },
    { label: "Kimi K3.1 Pro", value: "moonshotai/kimi-k3.1-pro", thinking: required(["low", "medium", "high", "max"], { variants: hosted }) },
    { label: "MiniMax M3.1 Flash", value: "minimaxai/minimax-m3.1-flash" },
    // The hosted Chat schema forbids extra properties and omits the effort field advertised on the model card.
    { label: "GLM-5.3 Flash", value: "z-ai/glm-5.3-flash" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Azure OpenAI

const azureOptional = optional(WITH_XHIGH);
const azureRequired = required(WITH_XHIGH);

const azureopenai = {
  kind: "openai-compat",
  thinkingProtocol: "effort",
  category: "aggregator",
  label: "Azure OpenAI",
  docs: "https://learn.microsoft.com/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure",
  // endpoint 留空：由用户填入各自的 Azure 资源地址，由 wireUrlNormalizer 补全 /openai/v1/chat/completions。
  endpoint: "",
  // 无 defaultTemperature：官方将 temperature 列入 reasoning 模型不受支持清单，统一不下发。
  defaultModel: "gpt-6.2-sol",
  // 2026-11-23 复核（Azure 在售型号表 + OpenAI 逐型号页）：GPT-6.2 系列（astra / sol，11-17 发布）
  // 与 6.1-terra 已进 Azure 在售表；同代换代默认 gpt-6.2-sol（日常档；实际部署名由用户自填）。
  // gpt-chat-latest 思考固定且不支持 reasoning_effort 参数，故不打标。
  models: [
    { label: "GPT-6.3 Astra", value: "gpt-6.3-astra", thinking: azureRequired },
    { label: "GPT-6.2 Sol", value: "gpt-6.2-sol", thinking: azureRequired },
    { label: "GPT-6.1 Terra", value: "gpt-6.1-terra", thinking: azureOptional },
    { label: "GPT-6 Luna", value: "gpt-6-luna", thinking: azureOptional },
    { label: "GPT-5.6 Sol", value: "gpt-5.6-sol", thinking: azureOptional },
    { label: "GPT-5.6 Terra", value: "gpt-5.6-terra", thinking: azureOptional },
    { label: "GPT-5.6 Luna", value: "gpt-5.6-luna", thinking: azureOptional },
    { label: "GPT-chat-latest", value: "gpt-chat-latest", thinking: fixed },
    { label: "GPT-5.4 Mini", value: "gpt-5.4-mini", thinking: azureOptional },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Custom (OpenAI-compatible)

const llm = {
  kind: "custom",
  category: "aggregator",
  label: "Custom (OpenAI-compatible)",
  // 通用 OpenAI 兼容端点（本地运行如 Ollama / LM Studio / vLLM 或自建代理 / LiteLLM 等）。
  // defaults.url 留空由用户自选或手动填入。
  // sendSystemPrompt 默认开启，若本地模型拒绝 system 角色可在设置中关闭。
  // maxTokens 作为本地模型防重复输出的安全保护。
  defaults: { url: "", apiKey: "", model: "", temperature: 0.7, maxTokens: 0, sendSystemPrompt: true, useRelay: false, batchSize: 10, contextBatchSize: 1, contextWindow: 30 },
  endpoints: [
    ...LOCAL_RUNTIME_ENDPOINTS,
    { label: "LiteLLM", url: "http://127.0.0.1:4000/v1/chat/completions", docs: "https://docs.litellm.ai/docs/" },
    // Both installed gateways use 20128, but their products and docs are separate.
    // The 9Router source checkout's 20127 still works when entered manually.
    { label: "9Router", url: "http://127.0.0.1:20128/v1/chat/completions", docs: "https://github.com/decolua/9router" },
    { label: "OmniRoute", url: "http://127.0.0.1:20128/v1/chat/completions", docs: "https://github.com/cheaper-inference/OmniRoute" },
    { label: "Together AI", url: "https://api.together.ai/v1/chat/completions", docs: "https://docs.together.ai/docs/inference/openai-compatibility" },
    { label: "Fireworks AI", url: "https://api.fireworks.ai/inference/v1/chat/completions", docs: "https://docs.fireworks.ai/tools-sdks/openai-compatibility" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Volcengine Coding Plan

const volcengine = {
  kind: "openai-compat",
  category: "llm",
  hidden: true,
  label: "Volcengine Coding Plan",
  endpoint: "https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions",
  defaultModel: "doubao-seed-evolving",
  defaultTemperature: 0.7,
  docs: "https://docs.volcengine.com/docs/ark/coding-plan-personal-get-started",
  apiKeyUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
  defaultUseRelay: true,
  // 模型列表依据官方 Coding Plan 个人版 Model Name 表。
  // 2026-12-01 复核：官方模型下线公告列 kimi-k3 于 2026-11-25 14:00（UTC+8）停服。
  // https://docs.volcengine.com/docs/ark/coding-plan-personal-model-deprecation?lang=zh
  models: [
    { label: "Doubao Seed Evolving", value: "doubao-seed-evolving" },
    { label: "Doubao Seed 2.1 Pro", value: "doubao-seed-2.1-pro" },
    { label: "Doubao Seed 2.1 Lite", value: "doubao-seed-2.1-lite" },
    { label: "Doubao Seed 2.0 Mini", value: "doubao-seed-2.0-mini" },
    { label: "GLM-5.4", value: "glm-5.4" },
    // GLM-5.3 stops service on 2027-01-05; plan recommends GLM-5.4.
    { label: "GLM-5.3 Flash", value: "glm-5.3-flash" },
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-v4.1-flash-1214" },
    { label: "DeepSeek V4.1 Flash", value: "deepseek-v4.1-flash" },
    // V4 Flash is marked pending retirement; plan recommends V4.1 Flash.
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro" },
    { label: "Kimi K3.1 Pro", value: "kimi-k3.1-pro" },
    { label: "Kimi K3.2 Flash", value: "kimi-k3.2-flash" },
  ],
} satisfies CatalogProvider;

// #endregion

// #region Alibaba Bailian Token Plan

const alibaba = {
  kind: "openai-compat",
  thinkingProtocol: "qwen",
  category: "llm",
  hidden: true,
  label: "Alibaba Bailian Token Plan",
  endpoint: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
  defaultModel: "qwen3.8-flash",
  defaultTemperature: 0.7,
  docs: "https://help.aliyun.com/model-studio/token-plan-personal-overview",
  apiKeyUrl: "https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal",
  defaultUseRelay: true,
  // 模型列表依据 Token Plan 个人版模型清单。
  models: [
    { label: "Qwen4 Max", value: "qwen4-max", thinking: optional(["low", "high", "xhigh"]) },
    { label: "Qwen 3.8 Max", value: "qwen3.8-max", thinking: toggle },
    { label: "Qwen 3.8 Flash", value: "qwen3.8-flash", thinking: toggle },
    { label: "DeepSeek V4.1 Flash 1214", value: "deepseek-v4.1-flash-1214" },
    { label: "DeepSeek V4.1 Flash", value: "deepseek-v4.1-flash" },
    { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro" },
    { label: "DeepSeek V4 Pro 0813", value: "deepseek-v4-pro-0813" },
    { label: "DeepSeek V4 Flash 0731", value: "deepseek-v4-flash-0731" },
    { label: "GLM-5.4", value: "glm-5.4" },
  ],
} satisfies CatalogProvider;

// #endregion

// Declaration order is the picker order.
export const catalog = {
  gtxFreeAPI,
  edgeFreeAPI,
  tinytranslate,
  google,
  deepl,
  deeplx,
  azure,
  qwenMt,
  translategemma,
  milmmt,
  deepseek,
  openai,
  claude,
  gemini,
  qwenPlatform,
  moonshot,
  doubao,
  mimo,
  zhipu,
  minimax,
  stepfun,
  qianfan,
  mistral,
  grok,
  cohere,
  yandex,
  // General aggregators, subscription gateways, specialist hosting, custom.
  openrouter,
  bailian,
  tokenhub,
  siliconflow,
  opencodeZen,
  opencodeGo,
  groq,
  cerebras,
  nvidia,
  azureopenai,
  llm,
  // Subscription plans stay hidden until the user opts in.
  volcengine,
  alibaba,
} satisfies Record<string, CatalogProvider>;
