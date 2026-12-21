// Edit catalog.ts for models, endpoints and thinking policies.
import { catalog } from "./catalog";
import type { CatalogModel, CatalogProvider, OpenAICompatProviderSpec, ProviderModel, ProviderSpec, ServiceCategory } from "./types";
import { decideThinking, thinkingOptions, type ThinkingScope, type ThinkingPolicy } from "./thinking";
import type { ThinkingDirective, TranslationConfig, TranslationProvider } from "./types";
// 纯 URL 工具，放在零依赖的 services/shared 里 —— 端点解析 (拼 ?endpoint=) 与
// 这里的分类必须用【同一个】规范化，否则界面判成官方、线上却因大小写/尾斜杠
// 被中转 allowlist 精确匹配拒掉 (exact match)。
import { canonicalEndpoint, completeAzureUrl, completeClaudeUrl, completeOpenAICompatUrl, isPrivateEndpoint, relayUrl, usesBuiltinRelay } from "./services/shared";

export type { OpenAICompatProviderSpec, CustomProviderSpec, ProviderModel, ProviderSpec, ServiceCategory } from "./types";
export type { EffortLevel } from "./thinking";

// ⚠ 选品规则：AI provider（category: llm / aggregator）里【不放专属翻译模型】。
//   专属 MT 只属于 category: "machine-translation" 的那几个 provider（qwenMt /
//   translategemma / milmmt / deepl / google …）—— 它们是按 MT 的调用契约【单独实现】的
//   （固定提示词、关掉上下文与术语表开关、逐 SKU 的语种支持表）。挂在 llm 类 provider 下
//   只是"多一个能选的 id"，却拿不到那套契约，而且会误导人：本工具支持 130+ 语种，这类
//   模型的覆盖面小得多（实测 command-a-translate 只有 23 种、上下文 8K、官方还要求生产
//   使用先联系销售）。要 MT 质量 → 让用户去选 machine-translation 类。
//
// ⚠ 收 provider 的门槛（2026-11-11 与维护者定）—— 管【这家在不在表里】，与下面
//   「收型号的三条判据」（管【这家收哪些 SKU】）是两层，别互相顶替。
//   收：① 模型厂商官方平台；② 有真实主体 + 自有/租用推理算力（GPU、RDU 等专用
//      加速器）的推理平台，含官方合作聚合；③ 不转售模型 API 的工具平台
//      （llm Custom 属这类：它只把用户自己的端点接进来）。
//   不收：无自研模型、又无自有/租用算力，纯转售上游模型 API（尤其 Claude / GPT /
//      Gemini 等闭源模型）的转售商。四类红旗：匿名主体或新注册账号、远低于官方的
//      价格、空投 / 签到 / 轮盘等羊毛机制、白标分销（reseller storefront）。
//   ⚠ 【从宽判据：只放给【知名】的官方合作聚合】openrouter / opencodeZen / opencodeGo
//      同样不自有算力，但它们是业内广泛使用、可公开查证的知名聚合平台，且按上游官方
//      标价【平价】转售、主体可查（公司名 + 管辖地）、四类红旗一条不中 ⇒ 按「官方合作
//      聚合」收。别按字面把这三家删了。
//      ⚠ 知名是【硬条件】：平价 + 主体可查 + 零红旗只是必要条件，不知名的新站三条全中
//      也不收 —— 「官方合作」这层关系无从机械核实，知名度是唯一能从外部查证的门槛，
//      用来把口子限定在少数可辨认的平台上。重心仍是红旗，不是"有没有自己的机房"：
//      算力那条是用来挡匿名低价羊毛分销的，不是要求每家自建数据中心。
//      反例：atlascloud 四类全中，已整家删除（取证见 PROVIDERS 里那条删除说明）。
//   ⚠ 这条门槛【没有机械闸，也别加】：「有没有自有/租用算力」「主体是否匿名」不是能
//      从代码或免 key 目录里算出来的东西，写测试只会假绿。靠一手取证（厂商自己的
//      about / pricing / credits 页 + 目录实拉）逐轮人判。
//
// ⚠ 每次更新模型清单，除了加/删 SKU，必须逐条确认这三件事：
//   ① defaultModel 仍在 models[] 里（registry.test 会拦，但别等测试）；
//   ② 默认模型【近期没有下架计划】—— 默认是最要命的那一条：它烂掉等于整个 provider
//      开箱即坏。实例见 nvidia 条目（当时的默认模型挂着 `DEPRECATION: 09/19/2026`，
//      两天后死；只有实拉 /v1/models 才看得见）；
//   ③ 该条目的 docs 链接仍指向在售型号（下架常伴随文档改版，链接会先 404）。
//   ④ **官方明确点名退役或弃用的型号一律先清，也不新收**：
//      「即将下线」等已宣布的退役计划即使未写日期，也从该产品线的下拉项撤下；
//      不因某个网关的目录里还列着它就留下（网关表不标退役日期，退役以模型方页面为准）。
//      同族有退役日期的整族一起清 —— 例：Kimi「12 月底下线所有 K2 系列」一次性带走了
//      moonshot / openrouter / opencodeZen / tokenhub 的 k2.6 与 k2.7-code、
//      volcengine 的 k2.8-preview。存档里选过这些 id 的人会拿到明确报错并自行改选
//      （与「模型 id 退役不迁移、报错可见可自救」的定案一致，不做静默迁移）。
//   厂商更新按 docs/provider-maintenance.md 执行。先跑 yarn provider:review，
//   已有取证用 yarn provider:review analyze。仅对差异和未验证项补查对应官方资料。

// 【openai-compat 一律带可选 url 字段】(buildOpenAICompatDefault 无条件
// `base.url = ""`)。这里曾有一条派生规则 acceptsCustomUrl(allowCustomUrl ||
// 有中转路由),已连同 allowCustomUrl 字段一起删除 —— 那套机制把「用户有没有
// 逃生口」交给两个与之无关的标志决定，结果 qianfan/cohere/openrouter/groq/
// siliconflow 等多家零退路，不是谁判断过，是漏了。而 DeepSeek 判例
// (探测全绿、真实用户仍被上游按 origin 拦 403，见 services/llm.ts 的 403 重写)
// 证明「谁会被拦」无法预判 —— 无法预判的风险就不该用"逐条记得写"的 opt-in
// 分配退路，默认人人有才是与之匹配的设计。
// url 的三种取值语义由 classifyEndpointUrl(见 getProviderEndpoints 附近) 统一
// 判定：空/官方默认、官方变体、真自定义 —— UI 与端点解析共用同一判据。

// ─── docs / apiKeyUrl 的维护约定 ────────────────────────────────────────────
// 全部链接已实测过两轮（后者带浏览器 UA + Accept-Language 双探，bare 与 zh/en 各一遍），
// 无死链;修正会重定向的地址，规则是【写最终落点，别让用户多跳一次】:
//   · 域名迁移 → 直接写新域 (console.anthropic.com → platform.claude.com、
//     platform.moonshot.cn → platform.kimi.com)
//   · 落到更具体的子页 → 直接指子页 (deepl 的 request-translation、
//     minimax 的 text-chat-openai)
//   · 文档站改版 → 按新结构写 (火山把数字文档号换成语义路径:docs/82379/1330310
//     → docs/ark/model-list、…/1928261 → docs/ark/coding-plan-personal-get-started,
//     后者原本还写着 www 域、违反下面那条「必须用 docs.volcengine.com」的规则，一并修;
//     SiliconFlow /cn/api-reference/… → /docs/api/chat-completions-post)。
// ⚠ 【locale 段：能不写就不写】。本项目支持 19 语言，把任一 locale 写死都会
// 让另一半用户落在读不懂的页面上。判据只有一条 —— 去掉 locale 段后仍可达
// 且会按 Accept-Language 自动适配的，就不写：
//   · 不写:learn.microsoft.com(zh→/zh-cn/、en→/en-us/)、help.aliyun.com
//     (zh→/zh/、en→/en/，复测仍自适应)、www.deepl.com(zh→/zh/)、
//     mimo.mi.com(无段直达)、docs.siliconflow.cn 新站 (无 locale 段，双语探同一落点)
//   · 必须写:docs.bigmodel.cn/cn/、platform.claude.com/docs/en/ —— 去掉即
//     404,locale 是路径的必需组成部分，不是本地化开关;platform.stepfun.com 的
//     /zh/ 也是 (文档只有中文，去段 404)
// ⚠ curl 探测在这里【会骗人】:不发 Accept-Language 时微软/阿里都落到英文页，
// 看着像"301 到 /en-us",据此"修正"就是把中文用户锁死（曾经就这么错过一次：
// 按无语言头的探测结果把某个 docs 地址改成了 /en-us）。
// 复查时务必带上语言头对比两次。
// 【不改】的两类，别把它们当问题：
//   · apiKeyUrl 跳登录/授权页 (mistral、cohere、openrouter、siliconflow、
//     腾讯、opencode、Google AI Studio):未登录时必然如此，登录后直达目标页。
//   · yandex 跳验证码页：该站对脚本抓取一律返回验证码，浏览器打开正常
//     (核对 SKU 必须用浏览器，见 yandex 条目注释)。
// ⚠ 火山：必须用 docs.volcengine.com,www 域会 301 且脚本/扩展都读不到内容。
// 复查方法：把厂商目录的 docs/apiKeyUrl 抽出来 curl -sSL -w '%{url_effective}',
// 落点与原地址不同的就是候选 —— 再按上面两类规则判断改不改。

// ─── 型号与协议复核 ────────────────────────────────────────────────────
// scripts/provider-facts 从这里读取预设。公开目录按产品独立取证，ID 命中只证明在册。
// OpenCode 逐项核对 api，OpenRouter 核对 endpoints 和文本模态。缺少协议证据时
// 查该套餐及地区的官方接口表，不从同族、其他网关或模型名称推断。
// 日常巡检不读取用户凭证，不调用推理。新增机器可读来源时补解析器和离线测试。
// ⚠ 反过来，【逐型号文档页缺页也不是下架信号】：文档页会 404、会分片渲染、会只带出
//   表格一截，而目录实拉是字面在册。判在册以目录为准，文档页只作正文证据 —— 据缺页
//   删条目造过假红（siliconflow 的 pricing 页缺行、公开 model 卡拼不出 slug 同形）。
// ⚠ 另一条【二手】状态源：`models.dev/api.json`（~460KB，228 个 provider，逐模型带
//   `status: active|deprecated|beta`）。它的用法是【起疑清单】——一轮扫下来只该拿到
//   "这些条去看一眼一手"，不该直接照它改：2026-10-13 全仓对账时它给的 4 类信号里
//   只有 1 类经得起一手复核（opencodeGo 的 kimi-k2.6 标 deprecated，而 Go 页三张表、
//   Console 的 Deprecated 表、实拉目录与探针四条一手证据都不认 ⇒ 留着）。
//   ⚠ 用它之前先把 provider 对对干净：同族有多条产品线（alibaba vs alibaba-token-plan、
//   volcengine vs volcengine-coding-plan、opencode vs opencode-go），按【端点 host 猜】
//   会匹配错兄弟、把"人家目录没这条"当成失效（本轮第一版就这么误报过 mistral/tokenhub
//   的一串），要按产品逐条显式映射。
//
// ⚠⚠ 复核【换代】(该不该把某条换成更新的一代) 与复核【在册】是两件事，方法也不同：
//   在册 = 逐条命中即可；换代 = 要按【家族】把目录里同族的兄弟 id 全列出来再判断。
//   本轮就是用家族扫描抓到 opencodeGo 的 qwen3.6-plus（同目录在售 3.7-plus，又新又便宜）
//   —— 只查"在不在册"永远放过这种滞后项。
//   ⚠ 家族扫描【不能按数字大小排新旧】，两个真实反例：
//     · x-ai/grok-4.20 的数字 (4,20) > grok-4.7 的 (4,7)，但 OpenRouter 的 `created`
//       显示 4.20 = 2026-03-31、4.7 = 2026-09-21，厂商文档里 4.20 是 3 月那代 ⇒ 【4.7 更新】。
//     · openai/gpt-oss-120b 与 gpt-oss-20b 是【同一代的两个尺寸】，不是新旧两代。
//   判新旧要用【出处】：目录的 created/release date、厂商定价表的排列、文档的
//   "previous-generation / legacy / newer" 措辞；数字序只能当线索，不能当结论。
//   ⚠ 也别把"同族有更新的型号"一律当成该换：本表多处是【刻意】留旧代或留便宜档的
//   （stepfun 默认 3.5-flash 是语言向旗舰而 3.7 是多模态向；opencodeZen 收
//   deepseek-v4.1-flash 是为了成本梯度而不是追新）。改之前先读那条自己写的判据。

// ─── 收型号的三条判据（全表通用，条目只写"本家属于哪条 + 一手依据"）──────────
//
// ① 【形态】—— 官方文档与目录【没有】的东西一律不收。老型号（同族旧代 / 同价旧代）、
//    preview / 细分档（-highspeed 这类速度变体）、专化档（代码 / 视觉 / 角色扮演 /
//    生图 / 语音）、渠道变体后缀（-aws / -az / -ccmax / -coding、Pro/ 付费前缀）都归这条。
//    典型误判是"厂商还在卖"就收 —— 在售 ≠ 该进下拉（openrouter 的 grok-4.20-0309
//    与 qwen3.8-27b:free 都还挂着，却分别是旧世代 pinned SKU 与 0 endpoints）。
// ② 【地域可达性不是收型号的判据】。Anthropic 的 API 不对中国大陆开放、OpenRouter 对
//    Anthropic 型号按地区限制 —— 但本站受众含大量海外用户。曾据"国内用不了"删掉
//    openrouter 上的 Claude 系，那是拿【我们的用户能否调用】顶替【该 slug
//    是否在册】，与既定口径不符。判形态（①）与判在册，不掺受众。
// ③ 【老型号不留、默认必须是当下最稳的那支】。默认档烂掉等于整个 provider 开箱即坏
//    （nvidia 的默认模型曾挂着 DEPRECATION 标记两天后就死；siliconflow 的默认曾指向
//    一个目录里根本不存在的 id）。代价是"还能调"的老 id 不在列表里 —— 用户手填仍可。
//
// ⚠ 上面这三条是【收什么】；头部「带 key 实拉服务目录」那段是【怎么核】。两者分开：
//   核法（通道、免 key 清单、二手源怎么用）只写在头部一处，条目不再复述。

// ─── 条目注释怎么写：写【当前状态】，不写【复核流水】────────────────────────
//
// ⚠ 本文件曾经一条纪律都没有，于是每轮复核都在条目下【追加】一段「复核 YYYY-MM-DD
//   （用什么通道）：在册 N 条逐条命中 ✓」。三十个 provider 各挂一段，半年下来同一
//   个事实有了三四种说法，新人得把一整屏的日期倒着读一遍才能知道现在是什么状态。
//   **日期不是信息，「当前是什么」才是。** 下面三条是硬要求：
//
// ① 【结论未变就不写】。复核的产出是「发现变化」而不是「又核了一遍」。清单与目录
//   逐条对得上时，那是默认状态，不需要留痕 —— 真要留，一句「目录实拉：在册 N 条
//   全部在册」即可，不必带日期与通道（通道选择见上面那张表）。
// ② 【写状态，不写过程】。「2026-10-13 实拉发现 X ⇒ 改成 Y」要改写成「Y，因为 X」
//   —— 判据留，日期与「这轮/上次/此前」删掉。日期只在两种情况下有价值：① 厂商的
//   **硬截止日**（某 SKU 何时下线，届时这条记录本身就是过期信号）；② 该结论**会随
//   时间失效**且失效时没人会注意到（即将退役、限量入口）。其余一律不写日期。
// ③ 【推翻旧结论时，写清推翻它的是什么】——不是写「之前的结论错了」，而是写清
//   一手证据（如「按总览 Featured 区判『已滚到 6.1-sol』是看漏了 Featured 与全目录
//   的区别」）。否则下一个人会把被推翻的旧结论再推一遍。
//
// ⚠ 判据与理由【可以】留，日期【不要】留 —— 本文件大量注释的价值正在于那些判据
//   （为什么默认是 turbo 而不是榜首、为什么这条不收），它们是决策记录，与复核
//   流水不是一回事，别在压缩流水时顺手删掉。
//
// ⚠ 顺带一条反向纪律（stepfun 那条「⚠ 待修」的教训 generalize 到全文件）：
//   **注释描述的状态必须等于代码的真实状态。** 一条还写着「待修 / 待确认 / 稍后
//   改」的注释留在已修的代码旁边，会让下一个人以为 bug 还在 —— 重复调查一遍，
//   或者更糟：照着它去「修复」一个已经正确的清单。修完就把那段删掉，别留档。
// 退役 id 的处置 = 【直接删，不迁移】。不设迁移表、不记退役账（已定案）：
// 与本仓一贯的"老型号不留、不做向后兼容垫片"同一条方针 —— 消费方存档里的旧 id 会
// 以一次可见、可自救的报错呈现（重选即可），比静默把用户迁到自选之外的型号诚实。
// 默认档随清单滚动直接改 defaultModel。provider 级【键名】改名是另一种失败
// （丢的是五张表的键，不是少一个型号），那由消费方自己的 PROVIDER_ID_MIGRATIONS 管。

type ProviderKey = keyof typeof catalog;

export function catalogModels(service: string): readonly CatalogModel[] {
  const spec: CatalogProvider | undefined = catalog[service as ProviderKey];
  return spec?.models ?? [];
}

// Only presets belong in UI options and downstream model lists.
function presets(spec: CatalogProvider): ProviderSpec {
  const models: readonly CatalogModel[] | undefined = spec.models;
  return { ...spec, models: models?.filter((m): m is ProviderModel => !m.selection || m.selection === "preset") };
}

export const PROVIDERS = Object.fromEntries(
  Object.entries(catalog).map(([key, spec]) => [key, presets(spec)]),
) as { [K in ProviderKey]: Extract<ProviderSpec, { kind: (typeof catalog)[K]["kind"] }> };

export const MANUAL_THINKING_MODELS = (Object.keys(catalog) as ProviderKey[]).flatMap(provider =>
  catalogModels(provider).flatMap(m => m.selection === "manual" ? [{ provider, model: m.value }] : []),
);

// ========== Derived views ==========

// Narrow the key union to only OpenAI-compat entries. This preserves the
// specific literal union so consumers typing `Record<OpenAICompatProviderKey, T>`
// get exhaustiveness guarantees (e.g. services/index.ts's dispatch table).
export type OpenAICompatProviderKey = {
  [K in keyof typeof PROVIDERS]: (typeof PROVIDERS)[K] extends { kind: "openai-compat" } ? K : never;
}[keyof typeof PROVIDERS];

// OpenAI-compat subset — consumed by the factory in services/llm.ts.
export const OPENAI_COMPAT_KEYS = Object.entries(PROVIDERS)
  .filter(([, p]) => p.kind === "openai-compat")
  .map(([k]) => k) as OpenAICompatProviderKey[];

export const OPENAI_COMPAT_PROVIDERS = Object.fromEntries(Object.entries(PROVIDERS).filter(([, p]) => p.kind === "openai-compat")) as Record<
  OpenAICompatProviderKey,
  OpenAICompatProviderSpec
>;

// Services that behave as LLMs in the UI (prompt fields visible, context window, etc.).
export const LLM_MODELS: string[] = Object.entries(PROVIDERS)
  .filter(([, p]) => p.category !== "machine-translation")
  .map(([k]) => k);

/**
 * 不支持术语表的服务 (denylist)——没有任何「模型内」术语执行通道的纯 MT:
 * 既不吃 systemPrompt 术语块 (LLM 全系),也没有原生术语参数 (qwenMt 的
 * translation_options.terms)。这些服务只有事后的漏翻兜底网，UI 展示术语表
 * 入口会让用户误以为有完整执行能力。其余服务默认支持;新增无术语通道的 MT
 * 服务时在这里登记。
 */
export const GLOSSARY_UNSUPPORTED: ReadonlySet<string> = new Set(["gtxFreeAPI", "edgeFreeAPI", "google", "deepl", "deeplx", "azure", "translategemma", "milmmt"]);

/** Whether the glossary feature should surface (and enforce) for a method. */
export const supportsGlossary = (method: string): boolean => method in PROVIDERS && !GLOSSARY_UNSUPPORTED.has(method);

/**
 * Services where URL is the primary credential — apiKey is optional/absent
 * because the runtime is typically self-hosted (LM Studio, llama.cpp, vLLM,
 * LiteLLM proxy) and doesn't require auth. Affects:
 *   - UI: URL field shows as required (red *), apiKey hidden / not-required
 *   - Validation: URL emptiness blocks translation; missing apiKey is OK
 *   - Status: empty URL → "needs-config"; otherwise → "configured" (not "free")
 *
 * Add new services here when they fit this profile (URL required, apiKey optional).
 */
export const URL_IS_PRIMARY_CRED: ReadonlySet<string> = new Set(["llm", "translategemma", "milmmt"]);

// 注：曾短暂给厂商 provider 取消过自由填 URL 的输入框 (只留 endpoints 标签),
// 已【撤销】—— 总有自建代理 / 特殊网络的用户需要指一个别的地址，堵死这个口子
// 得不偿失。官方变体走 endpoints 标签，自由填的口子同时保留，两者不冲突：
// 标签选中的地址会被 resolveEndpoint 认出是官方变体 (见 services/llm.ts),
// 与中转开关互不干涉：开着就经中转转发到它，关着就直连过去。

/**
 * Services that work with zero user configuration because they fall back to a
 * public/shared endpoint when no credentials are supplied:
 *   - gtxFreeAPI: hits Google's translate-pa gateway with the public te_lib key
 *   - edgeFreeAPI: hits Microsoft Edge's free translator (keyless /translatetext — no auth, no JWT)
 *   - deeplx: empty URL falls back to our public THIRD_PARTY_ENDPOINTS.deeplx
 *
 * ⚠ 不是「上游有免费档」就能进来 —— 判据是【浏览器里那条零配置路径真的能跑】，
 * 而且要能稳定地跑。opencodeZen 曾短暂进过这个集合:console 的 *-free SKU 匿名直连实测
 * 200(2026-08-06),看起来完美符合。但 console 的免费档本来就很容易 429(实测撞到过
 * FreeUsageLimitError、Retry-After 77681 秒 ≈21.6 小时),而这个集合的语义是
 * 「零配置也能直接用」—— 一次成功的探测不等于这条路可依赖。
 * 三个留下的成员没有这个问题：各自要么公共端点无额度概念，要么按请求放行。
 *
 * 退出本集合是【两个壳一起退出】的：凭证门 getConfigStatus 由网页与 CLI 共用，
 * 所以 `yarn cli -m opencode` 也会要 key(实测 exit 2)。想按平台/按 useRelay
 * 分叉判定的话，「这个服务要不要凭证」就从一条规则变成两条 —— 有意不做。
 *
 * Effect:
 *   - Status block shows the "free" tag
 *   - "Configured services" chips row always lists them, even with empty config
 *
 * Do NOT add services here unless an empty config is genuinely functional
 * end-to-end without any user setup.
 */
export const NO_CRED_REQUIRED: ReadonlySet<string> = new Set(["gtxFreeAPI", "edgeFreeAPI", "deeplx"]);

/**
 * Methods that get a live pre-flight reachability probe in validate() before bulk
 * translation (a one-shot "Hello world" / health check). Membership follows one
 * principle: probe a method IFF its dominant failure mode would NOT already
 * fast-fail on its own AND probing it is free.
 *
 *   - gtxFreeAPI, edgeFreeAPI, deeplx: free public proxies — when down/rate-limited
 *     they throw NETWORK / 5xx errors, which don't trip the per-line auth-abort
 *     cascade, so without a probe a dead service slow-fails line-by-line. Probing
 *     is free.
 *   - llm, translategemma, milmmt: self-hosted (LM Studio / llama.cpp / vLLM / LiteLLM
 *     proxy) — "server not running" / wrong URL is a NETWORK error (no
 *     auth-abort), and the probe hits the user's own machine, so it's free.
 *     (指向 LiteLLM 之类网关时，probe 会经它转发到上游，严格说花一次微量补全;
 *     但网关挂掉 / 地址错才是这条路的主导故障，不 probe 就逐行慢失败。)
 *   - deepl: free tier returns 456 (quota) which is non-auth (no abort); the
 *     fast-fail is worth the tiny quota the probe spends.
 *
 * Deliberately EXCLUDED — paid cloud LLMs (openai, deepseek, claude, gemini, …)
 * and paid MT (google, azure, …): their dominant failure is a bad key (401/403),
 * which ALREADY fast-aborts the whole batch for free via the per-line auth-abort
 * cascade (isAuthError → abortControllerRef.abort()). Probing them would instead
 * spend the user's tokens/quota on a "Hello world" health check every cold run.
 *
 * Invariants (registry.test.ts): NO_CRED_REQUIRED ⊆ this set (free methods are
 * always cheap to probe), and the only LLM-category methods here are the
 * self-hosted `llm` (no paid cloud LLM is probed). validate()'s smart gate still
 * PROCEEDS (not blocks) on transient 429/5xx from these — the probe only
 * HARD-blocks definitive failures.
 */
export const PREFLIGHT_PROBE_METHODS: ReadonlySet<string> = new Set(["deepl", "deeplx", "llm", "gtxFreeAPI", "edgeFreeAPI", "translategemma", "milmmt"]);

/**
 * Services that require a non-empty URL **in addition to** apiKey. Compare with
 * URL_IS_PRIMARY_CRED (URL only, apiKey optional). Currently just Azure OpenAI,
 * where URL is the per-tenant resource endpoint and apiKey authenticates.
 *
 * Affects:
 *   - Validation: empty URL blocks translation
 *   - Status: empty URL (with apiKey filled) → "needs-config", not "configured"
 */
export const URL_ALSO_REQUIRED: ReadonlySet<string> = new Set(["azureopenai"]);

/**
 * apiKey 是否【可选】——「这个方法要不要用户填 key」的单一判据，两个集合的并。
 *
 * ⚠ 与 getConfigStatus 的关系：后者【不能】复用它。getConfigStatus 需要把两个
 * 集合【分开】看 (NO_CRED_REQUIRED → "free";URL_IS_PRIMARY_CRED → 看 url 填没填),
 * 合成 OR 会丢掉这个区别。这里回答的是另一个问题:"空 apiKey 该不该拦"。
 *
 * 消费者：服务层的 openAICompatRequest、设置表单的保存校验、状态块的
 * apiKey 输入框可见性。它们此前各自只查 URL_IS_PRIMARY_CRED —— 今天行为
 * 恰好正确，只因三个 NO_CRED_REQUIRED 服务的 defaults 里都没有 apiKey 字段;
 * 一旦某个免配置服务【带】可选 apiKey(opencode 曾经就是这个形状),表单就会
 * 用 "enterApiKey" 拦住一个旁边正标着「free」的服务。
 */
export const isApiKeyOptional = (method: string): boolean => NO_CRED_REQUIRED.has(method) || URL_IS_PRIMARY_CRED.has(method);

export type ConfigStatus = "free" | "needs-config" | "configured";

/**
 * Single source of truth: derive a normalized config status from a service's
 * current config. Used by ApiStatusBlock (tag color) AND the "configured
 * services" chips row in TranslationSettings — keep them in lockstep.
 *
 *   - "free": runs without credentials (NO_CRED_REQUIRED set, or rare future
 *      services where the spec has no apiKey field at all)
 *   - "needs-config": at least one required field (apiKey / url / region) is
 *      empty — UI surfaces this with a warning chip
 *   - "configured": all required fields populated
 */
export const getConfigStatus = (method: string, config: TranslationConfig | undefined): ConfigStatus => {
  if (!config) return "free";
  if (NO_CRED_REQUIRED.has(method)) return "free";

  // URL-only services (Custom OpenAI-compat, TranslateGemma): URL is the credential.
  if (URL_IS_PRIMARY_CRED.has(method)) {
    return typeof config.url === "string" && config.url.trim() ? "configured" : "needs-config";
  }

  // apiKey-based services. apiKey is required when the field exists; some
  // services additionally require URL (URL_ALSO_REQUIRED), region (Azure), or
  // folderId (Yandex — per-tenant scope embedded in gpt:// model URIs).
  const apiKeyOk = config.apiKey === undefined || (typeof config.apiKey === "string" && config.apiKey.trim() !== "");
  const urlOk = !URL_ALSO_REQUIRED.has(method) || (typeof config.url === "string" && config.url.trim() !== "");
  const regionOk = config.region === undefined || (typeof config.region === "string" && config.region.trim() !== "");
  const folderIdOk = config.folderId === undefined || (typeof config.folderId === "string" && config.folderId.trim() !== "");

  if (!apiKeyOk || !urlOk || !regionOk || !folderIdOk) return "needs-config";
  // apiKey === undefined here means a no-credential service we forgot to flag
  // in NO_CRED_REQUIRED — keep the safer "free" default rather than lying
  // about "configured" status.
  return config.apiKey === undefined ? "free" : "configured";
};

// User-facing service list, declaration-order. The cast widens `as const` literal
// types so optional `docs` / `apiKeyUrl` are uniformly accessible across entries.
export const TRANSLATION_PROVIDERS: TranslationProvider[] = Object.entries(PROVIDERS).map(([value, p]) => {
  const spec = p as ProviderSpec;
  return {
    value,
    label: spec.label,
    ...(spec.docs && { docs: spec.docs }),
    ...(spec.apiKeyUrl && { apiKeyUrl: spec.apiKeyUrl }),
  };
});

// Compose the TranslationConfig for each provider.
const buildOpenAICompatDefault = (spec: OpenAICompatProviderSpec<CatalogModel>): TranslationConfig => {
  const base: TranslationConfig = {
    apiKey: "",
    model: spec.defaultModel,
    // batchSize = line-by-line / non-context concurrency; kept high because
    // each request is a single short prompt. contextBatchSize = concurrent
    // context batches (heavy payloads, ~50 lines each); low default to avoid
    // rate-limit storms. Users with paid tier can raise either in settings.
    // contextWindow 50 (was 100): big windows let the LLM merge/renumber lines
    // on dense song-lyric / overlapping-dialogue sections, shifting translations
    // against their timestamps, and the huge requests time out near the tail of
    // long files. 50 contains both — a drift can only affect ≤50 lines.
    batchSize: 20,
    contextBatchSize: 3,
    contextWindow: 50,
  };
  // Note: no maxTokens here. Cloud LLMs already have server-side caps and
  // their models are RLHF-tuned out of repeat loops, so exposing an extra
  // knob just creates "I set 500 and my translations got truncated" support
  // tickets. The transparent passthrough in openAICompatRequest still respects
  // maxTokens when present (power users can import via JSON config), so
  // wiring stays consistent — only the surfaced UI default is gated.
  // defaultTemperature absent = provider never takes a temperature (locked /
  // rejected upstream) — omitting the field hides the UI input and keeps the
  // wire request param-free; migrateConfig strips stale stored values.
  if (spec.defaultTemperature !== undefined) base.temperature = spec.defaultTemperature;
  // url 对 openai-compat 一律存在 (空 = 官方默认端点)。它同时承载三种取值：
  // 官方变体 (endpoints 标签写入) 与真自定义地址 (逃生口 —— DeepSeek 判例证明
  // 上游按 origin 拦截无法预判，故人人都有，不再逐条 opt-in)。语义判定统一走
  // classifyEndpointUrl。
  base.url = "";
  if (spec.defaultUseRelay !== undefined) base.useRelay = spec.defaultUseRelay;
  // Include manual IDs even when the last controllable preset is removed.
  // migrateConfig only preserves keys present in the defaults.
  if (spec.models?.some(m => m.thinking?.levels)) base.thinkingEffort = {};
  return base;
};

// A removed picker entry alone is not evidence that a model has stopped working.
// Only block explicitly withdrawn selections on the original provider endpoint.
export function modelSelectionError(service: string, config?: Pick<TranslationConfig, "model" | "url">): string | undefined {
  const model = config?.model?.trim();
  const spec = PROVIDERS[service as ProviderKey] as ProviderSpec | undefined;
  if (!model || spec?.kind !== "openai-compat" || !catalogModels(service).some(m => m.selection === "blocked" && m.value === model)) return;
  if (!matchesOfficialEndpoint(service, config?.url, { variants: spec.relayAdditionalEndpoints })) return;
  return `${spec.label} ${model} was removed from Web Tools. Choose another model. / Web Tools 已移除 ${spec.label} 的 ${model}，请更换模型。`;
}

function matchesOfficialEndpoint(service: string, url: string | undefined, control: ThinkingScope) {
  if (service === "azureopenai") {
    return !!url && /^https:\/\/[a-z0-9-]+\.openai\.azure\.com\/openai\/v1\/chat\/completions$/.test(completeAzureUrl(url));
  }
  if (!url || classifyEndpointUrl(service, url).kind === "default") return true;
  // A documented direct URL need not be a quick pick or a public relay route.
  const target = canonicalEndpoint(wireUrlNormalizer(service)(url.trim()));
  if (control.variants?.includes(target)) return true;
  if (service !== "qwen" || !control.workspaceRegions) return false;
  // Only workspace hosts qualify. In particular, token-plan.cn-beijing is a different API.
  const region = /^https:\/\/ws-[a-z0-9]+\.([a-z0-9-]+)\.maas\.aliyuncs\.com\/compatible-mode\/v1\/chat\/completions$/.exec(target)?.[1];
  return !!region && control.workspaceRegions.includes(region);
}

export function resolveThinkingPolicy(service: string, model: string, url?: string): ThinkingPolicy {
  const hidden = { kind: "hidden", reason: "unverified" } as const;
  if (!model || (url != null && typeof url !== "string")) return hidden;
  const provider: CatalogProvider | undefined = catalog[service as ProviderKey];
  const entry = provider?.models?.find(item => item.value === model);
  const rule = entry?.thinking;
  if (!rule || !matchesOfficialEndpoint(service, url, rule)) return hidden;
  if ("reason" in rule) return { kind: "hidden", reason: rule.reason, fixedTemperature: rule.fixedTemperature };
  const protocol = rule.protocol ?? provider.thinkingProtocol;
  if (!protocol) return hidden;
  return { kind: "visible", custom: entry.selection === "manual", ...rule, protocol };
}

export const canDisableThinking = (service: string): boolean => !getProviderModels(service).some(m => m.thinking?.off === "minimum");

export function hasFixedTemperature(service: string, model: string, url?: string) {
  const policy = resolveThinkingPolicy(service, model, url);
  return policy.fixedTemperature === true;
}

function savedThinking(service: string, config: TranslationConfig | undefined) {
  const model = config?.model ?? "";
  const policy = resolveThinkingPolicy(service, model, config?.url);
  const stored = config?.thinkingEffort?.[model];
  // Older settings stored the binary On choice as medium. This is a storage
  // alias only; do not reinterpret requests or controls on unverified endpoints.
  const directive = stored === "medium" && policy.kind === "visible" && !policy.levels.length ? "on" : stored;
  return { policy, decision: decideThinking(policy, directive) };
}

export function deriveThinkingParams(method: string, config: TranslationConfig | undefined): ThinkingDirective | undefined {
  return savedThinking(method, config).decision.directive;
}

export function getThinkingControl(service: string, config: TranslationConfig | undefined) {
  const { policy, decision } = savedThinking(service, config);
  if (policy.kind === "hidden") return undefined;
  return {
    options: thinkingOptions(policy),
    value: decision.value,
    off: policy.off,
  };
}

/**
 * Quick-pick endpoints for providers that surface multiple URL options (regional
 * variants like qwen mainland/intl/us, or curated starter URLs for Custom).
 * Returns undefined when the provider doesn't declare any. The cast widens the
 * literal `as const` inference so TS sees endpoints as an optional BaseProvider
 * field on every entry.
 */
export const getProviderEndpoints = (service: string): Array<{ label: string; url: string; docs?: string }> | undefined => {
  return (PROVIDERS[service as ProviderKey] as ProviderSpec | undefined)?.endpoints;
};

/**
 * 该 provider 的中转 allowlist(= 官方端点集合，[0] 为默认):endpoints[] 优先，
 * 没声明的 openai-compat 回落到 [spec.endpoint]。resolveWireEndpoint 的默认
 * 目标、workerParity 测试都从这里取 —— 此前引擎与测试各写了一份同样的回落
 * 规则，测试等于在校验自己的抄本。
 */
export const getRelayAllowlist = (service: string): readonly string[] => {
  const spec = PROVIDERS[service as ProviderKey] as ProviderSpec | undefined;
  const eps = spec?.endpoints?.map((e) => e.url);
  const base = eps?.length ? eps : spec?.kind === "openai-compat" ? [spec.endpoint] : [];
  return spec?.relayAdditionalEndpoints?.length ? [...base, ...spec.relayAdditionalEndpoints] : base;
};

// wire 层对 config.url 的补全器 —— 【与各 service 实际做的完全一致】,这是
// classifyEndpointUrl(界面文案/芯片)、blur 自动补全、relayHint 判据的共同判据：
//   - claude:Messages 协议，bare host 补 /v1/messages(completeClaudeUrl)
//   - azureopenai:v1 GA 协议，资源根补 /openai/v1/chat/completions(completeAzureUrl)
//     —— 全员唯一 endpoint 留空的 openai-compat，没有官方地址可当默认
//   - 其余 openai-compat 全员 + 同协议的手写 service（名单就是下面那个集合，
//     它们都在各自实现里调 completeOpenAICompatUrl）
//   - 其余 (deepl/deeplx/gtxFreeAPI…):私有协议或资源基址，引擎
//     原样使用，这里也原样返回。
// ⚠ 改某个 service 的补全行为时必须同步这里 —— 界面所见与线上所打分叉，
// 就是这个函数存在要防的事故 (bare host 判 custom、文案与线上行为相反)。
const OPENAI_WIRE_CUSTOM_SERVICES: ReadonlySet<string> = new Set(["yandex", "llm", "nvidia", "qwenMt", "translategemma", "milmmt"]);
export const wireUrlNormalizer = (service: string): ((url: string) => string) => {
  if (service === "claude") return completeClaudeUrl;
  if (service === "azureopenai") return completeAzureUrl;
  const spec = PROVIDERS[service as ProviderKey] as ProviderSpec | undefined;
  if (spec?.kind === "openai-compat" || OPENAI_WIRE_CUSTOM_SERVICES.has(service)) return completeOpenAICompatUrl;
  return (u) => u;
};

export type EndpointUrlClass = {
  /** default = 空或官方默认端点;variant = 命中 endpoints[] 声明的官方变体;custom = 用户自己的地址 */
  kind: "default" | "variant" | "custom";
  /** 该选择对应的官方地址;custom 时 undefined */
  url?: string;
};

/**
 * `config.url` 落在三种语义中的哪一种。**只服务界面**(端点芯片高亮、blur 时
 * 文案区分),并作为 relayWouldServe 的"是不是官方地址"判据。
 *
 * 这里曾带过一个 `relayRoutable` 字段，用来表达"这个 url 会不会把中转关掉"。
 * 随着两轴解耦，那个概念本身消失了：中转开不开【只看开关】。
 *
 * 引擎不另算一遍:resolveWireEndpoint(下方) 的"能不能走内置中转"直接读这里的
 * kind —— 界面所见与线上所打【由构造保证】一致，不再是两套实现靠测试钉齐。
 */
export const classifyEndpointUrl = (service: string, url: string | undefined): EndpointUrlClass => {
  const spec = PROVIDERS[service as ProviderKey] as ProviderSpec | undefined;
  // localStorage/导入文件不是类型安全的:非字符串(消毒前的存量、手改)当 undefined
  // 处理，不能让设置表单在每次渲染时抛 TypeError 直到手清存储。
  const trimmed = typeof url === "string" ? url.trim() : undefined;
  // 「留空时实际会打哪个地址」:openai-compat 是 spec.endpoint;手写 kind 则看它
  // defaults 里预置的 url(gtxFreeAPI/qwenMt 有，llm/translategemma 是空 = 无默认，
  // 必须用户自己选)。⚠ 别改用 defaults.url 判 openai-compat —— 它们的 defaults.url
  // 一律是 ""(逃生口字段无条件配发),据此判会得出"没有默认端点"的错误结论。
  // URL 即凭证的服务 (llm/translategemma)【没有】隐式默认：留空 =「还没配」,
  // 与 getConfigStatus 的 "needs-config" 是同一句话。若在这里把 spec.endpoint 当成
  // 它的默认，端点标签会在 url 还空着时就亮起"已启用",而状态块同时写着"待配置"
  // —— 界面自相矛盾。(引擎侧留空仍会打 endpoints[0],那是另一层的兜底，
  // 状态块的"待配置"已经把话说清楚了。)
  //
  // 其余:claude/yandex 走最后那档 —— defaults.url 是 ""(逃生口),真正的默认地址
  // 写在 endpoints[0] 里，服务层的 *_DIRECT_ENDPOINT 也从那儿派生，三处同一来源。
  const defaultEndpoint = URL_IS_PRIMARY_CRED.has(service) ? undefined : spec?.kind === "openai-compat" ? spec.endpoint : getDefaultConfig(service)?.url?.trim() || spec?.endpoints?.[0]?.url;
  // ⚠ 按【引擎将要打的地址】比，不是裸字符串比 —— 两层规范化都要过：
  //  1. 补全 (completeXUrl):引擎在 resolveWireEndpoint 里先补全再比
  //     allowlist，所以 bare host(https://llm.api.cloud.yandex.net) 在引擎眼里
  //     【就是】官方端点、照常走中转;这里若按原文判成 custom，文案会宣称
  //     "该地址不会发往公共中转、请求直连",与线上行为正好相反。
  //     选择器 = wireUrlNormalizer(上方),按 service 与引擎逐一对齐 ——
  //     曾把 qwenMt/translategemma/llm/nvidia 漏成 identity，而它们的引擎都调
  //     completeOpenAICompatUrl:导入的 base_url 形态地址引擎打官方变体，界面
  //     却判 custom、芯片不亮。
  //  2. 规范形 (canonicalEndpoint):尾斜杠、主机大小写这类写法差异本就指向
  //     同一个官方地址;存量/导入的配置不经过输入框的 blur 补全，渲染时就得判对。
  if (!trimmed) return { kind: "default", url: defaultEndpoint };
  const key = canonicalEndpoint(wireUrlNormalizer(service)(trimmed));
  if (defaultEndpoint && key === canonicalEndpoint(defaultEndpoint)) return { kind: "default", url: defaultEndpoint };
  const variant = (spec?.endpoints ?? []).find((e) => canonicalEndpoint(e.url) === key)?.url
    ?? (spec?.kind === "openai-compat" ? spec.relayAdditionalEndpoints?.find((endpoint) => canonicalEndpoint(endpoint) === key) : undefined);
  if (variant) return { kind: "variant", url: variant };
  return { kind: "custom" };
};

/**
 * 内置公共中转【实际声明了哪些路由】—— 派生而不是手列，漏一个就红。
 *
 * 集合 = ① 带 `defaultUseRelay` 的 openai-compat(工厂据此配发 useRelay 字段)
 *        + ② 手写 kind 但自带中转的 claude / yandex
 *        + ③ llm(Custom)—— 见下面的分类说明。
 * workerParity.test.ts 也从这一个来源取键名去比对 Worker 的 PROVIDER_URLS。
 *
 * ⚠ 这里最容易画错的一条线是【Custom 整体进不进内置中转】。答案是**按芯片分**,
 *   不是按 provider 分 —— Custom 的 endpoints[] 里两类东西混在一起:
 *     · 八个本地运行时 (LM Studio / Ollama / llama.cpp / koboldcpp / Rapid-MLX /
 *       LiteLLM / 9Router / OmniRoute，全是 127.0.0.1):结构上【永远】不能中转，远端够不着，
 *       转发过去就是把请求变成探测 Worker 自身内网的探针;
 *     · 两个第三方聚合 (Together AI / Fireworks AI):固定、公开、HTTPS，与
 *       siliconflow / groq / cerebras 同型，理应和它们一样拿到逃生口
 *       路由 (origin 层封禁不可预测，deepseek WAF-403 就是先例)。
 *   所以判定不写死"llm 在/不在",而是交给 getBuiltinRelayAllowlist 逐条过滤 ——
 *   芯片增删时它自己是对的那一份，不需要人来同步这张名单。
 */
export const BUILTIN_RELAY_PROVIDERS: ReadonlySet<string> = new Set<string>([...OPENAI_COMPAT_KEYS.filter((k) => OPENAI_COMPAT_PROVIDERS[k].defaultUseRelay !== undefined), "claude", "yandex", "llm"]);

/**
 * 内置中转对某个 provider【允许转发到哪里】—— getRelayAllowlist 再滤掉
 * 「中转结构上到不了」的地址 (环回/内网，见 isPrivateEndpoint)。
 *
 * 对既有 provider 这层过滤是恒等的 (它们的 endpoints[] 全是公开 HTTPS 端点),
 * 所以它不改变任何现有行为 —— 它只为 Custom 的芯片表而存在：那 10 条里 8 条是
 * 本地运行时，进了 allowlist 就是把不可达的目标声明给中转。
 *
 * ⚠ 这【不是】安全边界本身：真正的边界是 worker 侧那份【部署者声明的、有限的、
 *   精确匹配】的 PROVIDER_URLS(调用方只能从集合里挑，不能自带)。本函数是它的
 *   客户端镜像 —— 两边由 workerParity.test.ts 钉住必须逐字一致。
 *   workerParity 另外单独钉住「llm 的 allowlist 里不许出现私有地址」。
 */
export const getBuiltinRelayAllowlist = (service: string): readonly string[] => getRelayAllowlist(service).filter((url) => !isPrivateEndpoint(url));

/**
 * 「中转【结构上】能不能到达这个地址」—— 与 relayBase 无关的独立一条判据。
 * 环回/内网地址只有用户自己那台机器够得着，远端 Worker 要么连不上 (它眼里的
 * 127.0.0.1 是它自己)、要么把请求变成探测自身内网的探针。
 *
 * 界面用它选提示文案 (不能对着一个拨了也不会生效的开关说「勾上就能用」),
 * relayWouldServe 用它退回直连。同一个判据，两处不重算。
 */
export const isPrivateRelayTarget = (service: string, url: string | undefined): boolean => {
  const trimmed = typeof url === "string" ? url.trim() : undefined;
  if (!trimmed) return false;
  return isPrivateEndpoint(wireUrlNormalizer(service)(trimmed));
};

/**
 * 「开中转对这组配置有没有效果」—— resolveWireEndpoint 的放行判据，也是
 * services/llm.ts「建议打开中转」提示的前置条件(指人去开一个开了也没用的
 * 开关，比不提示更糟)。
 *
 * 两条【结构性】否决先于一切，它们与"用户填了哪个地址"无关：
 *
 * ① 环回/内网目标 → 直连。中转到不了那里 (见 isPrivateRelayTarget)。
 * ② 内置公共中转【声明不了】这个目标 → 直连。这是两条独立的检查，别混成一条:
 *    · provider 不在 BUILTIN_RELAY_PROVIDERS 里 → 内置中转根本没有这条路由，
 *      发过去只会换一个无信息量的 400「Unsupported provider」,顺带把整条 URL
 *      (自建网关常带 ?token=SECRET) 留在那台机器的日志里;
 *    · provider 在集合里、但这个 url 判成 custom(不在它声明的端点集合内)→ 同样
 *      直连。**Custom 靠的是这一条**:llm【在】BUILTIN_RELAY_PROVIDERS 里 (它那两枚
 *      公开芯片确实有内置路由),挡住用户任意自填地址的是 classifyEndpointUrl 的
 *      custom 判定，不是"provider 不在集合"—— 早先的注释在这里写错过一次。
 *
 * ⚠ 【不把用户自填的地址发给内置公共中转】。内置中转只转发它声明过的端点，
 * 自填地址必然 400 —— 发过去毫无用处，却会把整条 URL 留在一台用户没打算牵涉的
 * 机器的日志里。这【不是】把「地址」「开关」两轴绑回去：开关照旧有效，只是这一种
 * 组合无处可去。
 * 用户自己的中转 (usesBuiltinRelay=false) 是另一回事：那台机器归他所有、
 * allowlist 由他声明 —— 这正是解耦要支持的场景，照发。
 * 「是不是官方地址」直接问 classifyEndpointUrl —— 与界面同一个判据，不重算。
 * ⚠ 它与 getBuiltinRelayAllowlist(worker 侧集合的客户端镜像) 必须永远一致 ——
 *   registry.test.ts 有一条等价性断言钉住这一点，别让「可中转」长出第二份定义。
 */
export const relayWouldServe = (service: string, opts: { url?: string; relayBase?: string }): boolean => {
  if (isPrivateRelayTarget(service, opts.url)) return false;
  if (!usesBuiltinRelay(opts.relayBase)) return true;
  return BUILTIN_RELAY_PROVIDERS.has(service) && classifyEndpointUrl(service, opts.url).kind !== "custom";
};

/**
 * 这个 provider 界面上有没有中转开关。withNetworkHint(services/index.ts) 用它决定
 * 该不该提「请开启中转」—— 指人去拨一个他那个 provider 根本没有的开关，
 * 比不提示更糟。
 *
 * ⚠ 判据是【默认配置里有没有 useRelay 字段】,不是 `spec.defaultUseRelay`:
 * 后者只是 openai-compat 工厂的输入 (buildOpenAICompatDefault 据此填字段),
 * 而手写 kind 的 claude / yandex 直接把 useRelay 写在自己的 defaults 里 ——
 * 按 defaultUseRelay 判会把这两家当成「没有中转」。这里与 TranslationSettings
 * 决定该不该渲染那个 Switch 的判据 (config?.useRelay !== undefined) 同源。
 */
const isRelayCapable = (service: string): boolean => getDefaultConfig(service)?.useRelay !== undefined;

/**
 * 「指他去开中转」这句话到底有没有用 —— withNetworkHint(services/index.ts) 的
 * CORS 改写与 deepseek 的 403 改写 (services/llm.ts) 共用这一个判据。
 * 三个前置缺一不可：有那个开关、现在没开、开了真会路由到位（relayWouldServe
 * —— 与端点解析、界面文案同一个判据，bare host / 官方变体 / 自建中转的取舍
 * 不在这里重算）。
 *
 * ⚠ 别退回成 `&& !opts.url`:那是旧的「自定义 endpoint 压过开关」优先级留下的，
 * 会连"填的就是官方地址"和"自己有中转"这两种真能获益的情况一起吃掉。
 */
export const relayHintWouldHelp = (service: string, opts: { useRelay?: boolean; url?: string; relayBase?: string }): boolean =>
  isRelayCapable(service) && !opts.useRelay && relayWouldServe(service, opts);

/**
 * 「这个地址是用户自己的」—— withNetworkHint(services/index.ts) 据此把网络错误改写成
 * CORS 提示 (中转帮不上，补救在对面服务器上)。两种形态缺一不可：
 * URL_IS_PRIMARY_CRED 那几家根本没有官方默认端点 (填什么都是他的);其余家
 * 则看他是不是填了个非官方地址。
 * ⚠ 单靠 kind==="custom" 会漏掉最常撞 CORS 的那批:LM Studio / Ollama 等
 * 本地运行时地址在 llm 的 endpoints[] 里有芯片，会被判成 "variant"。
 */
export const isUserSuppliedEndpoint = (service: string, url: string | undefined): boolean => URL_IS_PRIMARY_CRED.has(service) || classifyEndpointUrl(service, url).kind === "custom";

/**
 * THE wire-endpoint resolution —— 所有走中转开关的服务 (openai-compat 工厂 +
 * claude/yandex)唯一的出口地址计算。两轴正交:`url` 决定打哪个地址 (空 =
 * 官方默认),`useRelay` 决定走不走中转;唯一的组合限制见 relayWouldServe。
 * 中转路由键 = provider key(Worker 的 /api/{key} 就按它命名)。
 * 传输侧与分类侧过同一个 canonicalEndpoint:写法差异若只在一侧抹平，界面判
 * "官方"、Worker 的 exact-match 却 400。
 */
export const resolveWireEndpoint = (service: string, opts: { url?: string; useRelay?: boolean; relayBase?: string }): string => {
  const trimmed = opts.url?.trim();
  // 空 url → allowlist[0](官方默认)。调用方都是中转能力服务，allowlist 非空
  // 由构造 + registry.test 的「endpoints[0] 即默认」不变量保证。
  const target = trimmed ? wireUrlNormalizer(service)(trimmed) : getRelayAllowlist(service)[0]!;
  if (!opts.useRelay || !relayWouldServe(service, opts)) return target;
  return relayUrl(service, opts.relayBase, canonicalEndpoint(target));
};

/**
 * Curated common-model dropdown for the model input. Returns an empty array
 * (not undefined) when the provider hasn't declared any — keeps the UI
 * `<AutoComplete options={...}>` call shape unconditional and lets the model
 * field gracefully degrade to a plain text input behavior.
 */
export const getProviderModels = (service: string): ReadonlyArray<ProviderModel> => {
  return (PROVIDERS[service as ProviderKey] as ProviderSpec | undefined)?.models ?? [];
};

export const defaultConfigs = Object.fromEntries(Object.entries(catalog).map(([k, p]) => [k, p.kind === "openai-compat" ? buildOpenAICompatDefault(p) : p.defaults])) as Record<
  ProviderKey,
  TranslationConfig
>;

// Grouped Select options for the service picker UI.
const CATEGORY_LABELS: Record<ServiceCategory, string> = {
  "machine-translation": "Machine Translation",
  llm: "LLM APIs",
  aggregator: "Aggregators & Self-hosted",
};

export const categorizedOptions = (["machine-translation", "llm", "aggregator"] as const).map((cat) => ({
  label: CATEGORY_LABELS[cat],
  options: TRANSLATION_PROVIDERS.filter((s) => PROVIDERS[s.value as ProviderKey]?.category === cat).map(({ value, label }) => ({ value, label })),
}));

/**
 * 带 `hidden: true` 的 provider(目前 volcengine 方舟 Coding Plan、alibaba
 * 百炼 Token Plan 两个用途受限的订阅套餐端点)。行为层视图 (LLM_MODELS /
 * defaultConfigs / dispatch / CLI) 全量
 * 包含，UI 选择器通过本判据过滤 —— 全仓过滤 hidden 的唯一合法判据，别再手抄
 * key 集合。
 */
export const isUiHiddenMethod = (method: string): boolean => (PROVIDERS[method as ProviderKey] as ProviderSpec | undefined)?.hidden === true;

/**
 * 服务选择器 (TranslationSettings + ApiStatusBlock 两处 Select) 的数据源。
 * `showHidden` 关闭 (默认) 时滤掉 hidden provider;但【当前选中值】永远保留 ——
 * 经设置导入选中 hidden 服务的用户必须看到自己在用什么，antd Select 对不在
 * options 里的 value 只会显示裸 key。
 */
export const getVisibleCategorizedOptions = (showHidden: boolean, currentMethod?: string) =>
  categorizedOptions.map((group) => ({
    ...group,
    options: group.options.filter((o) => showHidden || o.value === currentMethod || !isUiHiddenMethod(o.value)),
  }));

// Lookups
export const findMethodLabel = (method: string): string => PROVIDERS[method as ProviderKey]?.label ?? method;

// Object.hasOwn 守卫:method 来自持久化/导入的字符串，"constructor"/"toString"
// 这类原型链键裸索引会返回【继承的函数】(truthy)—— useTranslationState 靠
// 本函数判断 storedMethod 是否合法的回退逻辑被骗过，validate() 在
// UNSUPPORTED_LANGS[method]?.has 上抛 TypeError，翻译按钮每次点击都炸。
export const getDefaultConfig = (method: string): TranslationConfig | undefined => (Object.hasOwn(defaultConfigs, method) ? defaultConfigs[method as ProviderKey] : undefined);
