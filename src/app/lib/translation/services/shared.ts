// ============================================================================
// Endpoint configuration & URL resolution
//
// The editable hosts a fork / self-hoster repoints live at the TOP of this block
// (LLM_RELAY_BASE, THIRD_PARTY_ENDPOINTS, PROXY_ENDPOINTS) — change one there and
// every service picks it up. BELOW them sit the helpers that turn a raw/partial
// user-supplied URL into the address actually fetched (relayUrl,
// completeOpenAICompatUrl). Ordered so each line only
// depends on what's above it: env flag → relay base + builder → endpoint maps →
// URL-completion helper → the precedence rule that ties them together.
// ============================================================================

// Use local API for: dev mode OR Docker (USE_LOCAL_API=true)
// Use remote API for: static export (production without USE_LOCAL_API)
const useLocalApi = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_USE_LOCAL_API === "true";

// Cloudflare Worker that proxies all OpenAI-compatible providers + Claude,
// strips CORS, forwards Authorization/x-api-key/anthropic-version headers, and
// routes by provider name under /api/{provider}. Users toggle this via the
// per-provider "useRelay" switch in API Settings when the browser can't reach
// the upstream directly.
export const LLM_RELAY_BASE = "https://llm-proxy.api2026.workers.dev";

/**
 * Build the relay URL for a provider key (e.g. `relayUrl("openai")`).
 *
 * `base` is the user's own relay, empty/absent = the built-in one. Only the
 * ORIGIN is user-supplied — the `/api/{provider}` path is a protocol contract
 * between this client and scripts/llm-proxy-worker.js, so a self-hosted relay
 * is a deploy of that same Worker source, not an arbitrary endpoint. That's
 * exactly what makes ONE base cover every relay provider at once.
 *
 * 两个字段各管一件事,不要混:`base` = 【中转在哪台机器】(全局,一次设置对所有
 * provider 生效);`targetEndpoint` = 【转发到哪个上游】(per-provider)。二者
 * 同时生效、互不覆盖。
 */
export const relayUrl = (provider: string, base?: string, targetEndpoint?: string): string => {
  // `targetEndpoint` = 要转发到的上游地址。Worker 按【自己声明的集合】校验后
  // 转发:调用方只能命中集合里的地址,不能自带 —— 所以这不是开放代理。
  // 省略 = 用该 provider 的默认端点(Worker 侧 allowed[0])。
  const suffix = targetEndpoint ? `?endpoint=${encodeURIComponent(targetEndpoint)}` : "";
  return relayBaseUrl(provider, base) + suffix;
};

const relayBaseUrl = (provider: string, base?: string): string => {
  // 【拼接必须用 normalizeRelayBase 的产物,不能用原始串】—— 校验与拼接必须对
  // 同一个输入有同一种理解,否则界面绿灯而运行时打错地方。
  // (历史:带 `?token=` 的 base 曾经【通过】校验,裸拼得到
  // `…?token=abc/api/openai`,整个 /api/{provider} 落进查询串、fetch 打到根路径,
  // Worker 对每个 provider 都回 400。现在 normalizeRelayBase 直接拒掉带
  // search/hash 的 base,那条路走不到了 —— 但"用产物拼"这条纪律仍然要守:
  // 下一个被加进 normalizeRelayBase 的规范化步骤同样得作用于拼接。)
  const trimmed = base?.trim();
  if (!trimmed) return `${LLM_RELAY_BASE}/api/${provider}`;
  const normalized = normalizeRelayBase(trimmed);
  // ⚠ 【非空但不合法 ≠ 没填】,绝不静默回落到内置中转。这个字段决定 apiKey
  // 发到【哪台机器】:自建中转的用户填错(把 base 写成 `…/api`、漏掉 scheme)
  // 时若回落,他的 key 就被送到他正要避开的那台公共 Worker 上,而翻译照常成功
  // ——唯一的信号是折叠抽屉里一个红框。宁可整轮翻译失败也不能悄悄换目的地。
  // 空串是另一回事:那是"用内置中转"的正常表达,上面已直接回落。
  if (!normalized) {
    throw new Error(`${RELAY_BASE_INVALID_MARKER}: ${trimmed} — fix it in API Settings, or clear it to use the built-in relay`);
  }
  return `${normalized}/api/${provider}`;
};

/**
 * 中转地址不合法的分类标记 —— 同 RELAY_HINT_MARKER 的用法:消息里嵌它,
 * retry.ts 的 NON_RETRYABLE_MESSAGES 引它,改措辞不会静默破坏分类。
 *
 * 必须【不可重试】:这是配置错误,不是瞬时故障。下一次尝试读的是同一个
 * localStorage 值,必然同样失败 —— 不标的话(错误无 status → isRetryableError
 * 的 `!status` 判真)每一行都会烧满重试预算,几百行的文件要转很久才报出
 * 一个用户改一下输入框就能解决的问题。
 */
export const RELAY_BASE_INVALID_MARKER = "relay base is not a usable http(s) origin";

/**
 * 把用户填的 relay base 规范化成 `origin + pathname`(去尾斜杠);不合法返回
 * undefined。
 *
 * 带 search/hash 的一律【拒绝】,不是静默丢弃。relayUrl 要在 base 后面接
 * `/api/{provider}`,查询串会把那个路径段吞掉,所以它在这个位置确实没有意义 ——
 * 但"没有意义"不等于"可以当它不存在":`https://gw.example.com/relay/?k=SECRET`
 * 正是带共享密钥的自建 Worker 的典型形状,悄悄抹掉 `?k=` 之后请求会打到用户
 * 自己的机器上却【没有那把钥匙】,一路 401/403,整份文档软失败进面板报一堆
 * 原始 HTTP 错误,而设置界面上那行 URL 连同 token 还原样显示着 —— 屏幕上没有
 * 任何东西指向真正的原因。拒绝掉,红框当场说清楚。
 */
const normalizeRelayBase = (base: string): string | undefined => {
  const cleaned = base.trim();
  if (!cleaned) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.search || parsed.hash) return undefined;
  const path = parsed.pathname.replace(/\/+$/, "");
  // base 不是 endpoint:relayUrl 会自己拼 /api/{provider}(理由见 isValidRelayBase)。
  if (/\/api(\/|$)/.test(path)) return undefined;
  return `${parsed.origin}${path}`;
};

/**
 * relayBase 【能不能用】—— 运行时(relayUrl 拼不出地址就抛)与 UI 即时校验
 * (TranslationSettings 的红框)共用这一条,两者必须同判据,否则界面绿灯而
 * 运行时报错。
 *
 * ⚠ 设置导入(sanitizeSettings)【不用】它,用的是 isSafeRelayBaseProtocol ——
 * 那里问的是另一个问题「能不能收进设置」,只看协议安全。理由见那个函数的注释:
 * 按"能不能用"丢字段会把 `…/relay/?k=SECRET` 这类合法自建地址静默删掉,而同
 * 一份文件里的 useRelay 与 apiKey 照常导入,key 就去了内置公共中转。
 *
 * 只放行可解析的 http(s):裸域名会变成打向本站的相对路径(见 relayUrl),
 * javascript:/data: 则是注入面 —— 而这个字段决定 apiKey 发到哪台机器,
 * 所以三个入口不能各写一半。空串【不算非法】,它是"用内置中转"的正常表达,
 * 由调用方各自处理(relayUrl 回落、sanitize 保留、UI 不报错)。
 *
 * 实现直接复用 normalizeRelayBase,于是【校验通过 ⇔ 拼得出地址】恒成立。
 * 分成两份写过一次:那时校验看解析后的 URL、拼接用原始串,`?token=abc` 校验
 * 绿灯却拼出 `…?token=abc/api/openai`(路径段被查询串吞掉)。
 */
export const isValidRelayBase = (base: string): boolean => normalizeRelayBase(base) !== undefined;

/**
 * 只问一件事:这个值【危险】吗 —— 即它会不会把 apiKey 送到 http(s) 之外的地方。
 *
 * 与 isValidRelayBase 分开,因为两者服务于不同的判断:
 *   · isValidRelayBase = "能不能用"(还要求无查询串、不是 /api 端点)——
 *     驱动 UI 红框与运行时抛错,用户看得见、改得动。
 *   · 本函数 = "能不能收进设置"—— sanitizeSettings 用它决定是否【丢字段】。
 * 只按前者丢字段会造成一个更糟的洞:分享来的设置里 `…/relay/?k=SECRET` 这种
 * 合法自建地址被静默删掉,而同一份文件里的 useRelay:true 和 apiKey 照常导入 ——
 * 接收方看到绿色"导入成功",之后每次翻译都把 key 发到内置公共中转。
 * 保留它:红框会说地址不可用,运行时也会抛,两处都看得见;而 javascript:/data:
 * 这类真正危险的值仍然被丢掉。
 */
export const isSafeRelayBaseProtocol = (base: string): boolean => {
  try {
    const { protocol } = new URL(base.trim());
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

export const isGtxLegacyEndpoint = (url?: string): boolean => url?.includes("/translate_a/") ?? false;

// Third-party proxy services (community-maintained endpoints)
// These are external proxy/relay services that provide:
//   - Free or alternative access to paid APIs
//   - CORS-friendly endpoints for browser-based applications
//   - Regional access optimization or rate limit workarounds
export const THIRD_PARTY_ENDPOINTS = {
  deeplx: "https://deeplx-serverless.api2026.workers.dev/translate",
} as const;

// Proxy endpoints for services that need CORS bypass
// These services are proxied through Next.js API routes (dev) or EdgeOne (prod)
// Used when:
//   - Official APIs have CORS restrictions in browser environments
//   - Need server-side API key handling for security
//   - Static export deployment requires edge function proxies
export const PROXY_ENDPOINTS = {
  deepl: useLocalApi ? "/api/deepl" : "https://api-translate.aishort.top/api/deepl",
  nvidia: useLocalApi ? "/api/nvidia" : "https://api-translate.aishort.top/api/nvidia",
} as const;

/**
 * Auto-complete a user-supplied OpenAI-compatible URL to its full
 * /v1/chat/completions endpoint. Handles common copy-paste shortcuts AND
 * fixes the two wrong-endpoint mistakes users commonly make:
 *   http://host:port            → http://host:port/v1/chat/completions
 *   http://host:port/v1         → http://host:port/v1/chat/completions
 *   http://host:port/v1/responses    → http://host:port/v1/chat/completions
 *     (Responses API, 2025 — different request shape, would 400)
 *   http://host:port/v1/completions  → http://host:port/v1/chat/completions
 *     (legacy text-completion API — takes 'prompt', not 'messages', 400s)
 * URLs that already end with /chat/completions or have a non-standard path
 * (Fireworks /inference/v1, custom proxies, etc.) are returned unchanged —
 * those users know what they're doing.
 */
// Claude-flavored URL completion (Anthropic Messages protocol — the
// chat/completions normalizer would rewrite to the wrong path)。放在 shared:
// 与 completeOpenAICompatUrl 同为纯 URL 工具,且 registry.classifyEndpointUrl
// 也要用它(见那边注释)。
//
// 只补【三种公认的 base 形态】,其余带路径的一律原样信任:
//   https://host              裸主机(自建中转)           → + /v1/messages
//   https://host/…/v1        版本段结尾(同 OpenAI 侧的 /v\d+$)  → + /messages
//   https://host/anthropic    「这棵子树说 Anthropic 协议」       → + /v1/messages
// 第三条不是某一家的写法:Cloudflare AI Gateway(…/{gw}/anthropic)、LiteLLM 的
// /anthropic/{path} 透传、第三方网关(subtitle-translator#66 的 syncera)三家独立
// 采用的同一个约定 —— 而 Messages 端点【按协议】必以 /messages 结尾(上面已放行),
// 所以这三种后缀都不可能是端点本身。ANTHROPIC_BASE_URL 给的就是 base,
// 官方 SDK 自己拼 /v1/messages —— 用户粘过来的必然是那个形态。
// ⚠ 别放宽成「任何路径都当 base」:llm-proxy-worker 自部署后的
// https://你的.workers.dev/api/claude 是【路径即端点】的重写型代理(worker 的路由
// 正则是 ^/api/{provider}$),补上去必然 400。
export const completeClaudeUrl = (url: string): string => {
  const cleaned = url.trim().replace(/\/+$/, "");
  if (!cleaned || cleaned.endsWith("/messages")) return cleaned;
  try {
    const parsed = new URL(cleaned);
    const path = parsed.pathname.replace(/\/+$/, "");
    const suffix = !path ? "/v1/messages" : /\/v\d+$/.test(path) ? "/messages" : /\/anthropic$/i.test(path) ? "/v1/messages" : undefined;
    // 路径插在 search 之前:`https://gw.com?key=x` 若裸拼成 `…?key=x/v1/messages`,
    // 路径整个落进查询串、fetch 打到网关根路径 —— 而带查询串的网关地址正是
    // 消毒层明确保留的形态(「查询串是自建网关地址的一部分」)。
    if (suffix) return `${parsed.protocol}//${parsed.host}${path}${suffix}${parsed.search}`;
  } catch {
    // Invalid URL — leave alone, fetch will throw a clearer error
  }
  return cleaned;
};

/**
 * 比较/传输用的规范形:小写 scheme+host(URL 解析器自动做)、去掉路径尾斜杠与 hash。
 * 不做等价化的两项是刻意的:http 与 https 不算同一个地址(安全语义不同),
 * 查询串保留(自建网关的 `?token=` 是地址的一部分)。
 * 解析不了的(无协议裸主机)原样返回 —— 那种输入 completeOpenAICompatUrl 同样不处理,
 * 到 fetch 时才报错,两边一致。
 *
 * ⚠ 分类(registry.classifyEndpointUrl)与传输(relayUrl 的 ?endpoint=)必须都过它。
 * 只在一侧规范化会造成:界面把 `https://API.MOONSHOT.AI/...` 判成官方端点、开关照常,
 * 而中转侧是 exact match,收到大写主机直接 400。
 */
export const canonicalEndpoint = (raw: string): string => {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return raw;
  }
};

export const completeOpenAICompatUrl = (url: string): string => {
  const cleaned = url.trim().replace(/\/+$/, "");
  if (!cleaned) return cleaned;
  if (cleaned.endsWith("/chat/completions")) return cleaned;
  // Rewrite OpenAI's other top-level endpoints (Responses / legacy completions)
  // to chat/completions. Strict /v\d+/ prefix so we don't mangle custom paths
  // like /custom/responses that happen to end the same way.
  if (/\/v\d+\/(responses|completions)$/.test(cleaned)) {
    return cleaned.replace(/\/(responses|completions)$/, "/chat/completions");
  }
  if (/\/v\d+$/.test(cleaned)) return `${cleaned}/chat/completions`;
  try {
    const parsed = new URL(cleaned);
    if (parsed.pathname === "" || parsed.pathname === "/") {
      // 同 completeClaudeUrl:路径插在 search 之前,别把它拼进查询串。
      return `${parsed.protocol}//${parsed.host}/v1/chat/completions${parsed.search}`;
    }
  } catch {
    // Invalid URL — leave alone, requireUrl/fetch will throw a clearer error
  }
  return cleaned;
};

/**
 * Azure OpenAI v1 GA：用户填的是【资源根】(https://<resource>.openai.azure.com，
 * 官方文档明写 https://<resource>.services.ai.azure.com 同形也收)，固定路径
 * /openai/v1/chat/completions 由我们拼。也接受用户直接贴 OpenAI 客户端示例里
 * 的 base_url 形态 (…/openai/v1) 或完整 chat/completions 全地址 —— 后两者旧实现
 * (裸字符串拼接)会拼出双份路径，这里顺带修正。APIM 网关等自定义前缀按旧行为
 * 处理:整体当 base 再拼固定路径。
 */
export const completeAzureUrl = (url: string): string => {
  const cleaned = url.trim().replace(/\/+$/, "");
  if (!cleaned) return cleaned;
  if (cleaned.endsWith("/chat/completions")) return cleaned;
  if (cleaned.endsWith("/openai/v1")) return `${cleaned}/chat/completions`;
  return `${cleaned}/openai/v1/chat/completions`;
};

/**
 * IPv4 点分四段判内网。**只有**它管 127 / RFC1918 / 链路本地 / CGNAT 这几条,
 * IPv6 那一支最终也要落回它 —— 别在两处各判一遍(IPv4-mapped 那条正是这么漏的)。
 */
const isPrivateIpv4 = (host: string): boolean => {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 127) return true; // 环回
  if (a === 10) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 169 && b === 254) return true; // 链路本地,含 169.254.169.254 云元数据服务
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC6598 CGNAT —— Tailscale 就用这一段
  return false;
};

/**
 * 这个目标是不是「只有用户自己那台机器够得着」的地址 —— 环回 / RFC1918 内网 /
 * 链路本地 / CGNAT / IPv6 ULA。
 *
 * ⚠ 存在的唯一理由:**中转结构上到不了那里**。127.0.0.1:11434(Ollama)这类地址,
 * 只有用户自己的浏览器能打开 —— 远端 Worker 去 fetch 它,要么 502 连不上(它眼里
 * 的 loopback 是它自己),要么就是把用户的请求变成一把探测 Worker 自身内网的
 * SSRF 探针。所以 relayWouldServe 对这类目标一律退回直连,开不开开关都一样。
 *
 * 判据是【目标地址】,不是 provider:同一批本地运行时芯片同时挂在 llm /
 * translategemma / milmmt 三个服务下,任何一家填了 127.0.0.1 都不该被中转。
 *
 * ⚠ 一律用 `new URL().hostname` 取主机名,别自己拆字符串 —— WHATWG 解析器已经
 * 替我们消掉了两种绕过写法,而手写正则会漏:
 *   · 十进制/十六进制 IP: `http://2130706433/`、`http://0x7f000001/` 都被规范化成
 *     `127.0.0.1`。这是白捡的,拆字符串就全漏了。
 *   · IPv4-mapped IPv6: `http://[::ffff:127.0.0.1]/` 被规范化成 `::ffff:7f00:1`
 *     (十六进制两段)。⚠ 曾经这里写的是 `host === "::ffff:127.0.0.1"` —— 解析器
 *     永远不产出那个形态,**那行是永不命中的死代码**,读起来却像处理了这条绕过;
 *     而它保护的正是本函数最要紧的那一档(环回)。下面显式把内嵌 IPv4 取回来。
 *
 * ⚠ 解析不了的输入返回 false —— 「不是内网」与「是内网」不同,解析失败该由
 * fetchJSON 抛出它自己更清楚的报错,不该在这里先编一个理由(历史上
 * `no-host.example.com` 这类无协议裸主机就是这么被放行的,行为不变)。
 *
 * ⚠ 【已知不覆盖的三种 IPv6 内嵌 IPv4 形态】(2026-10-13 实测,判成公网):
 *   · NAT64       `http://[64:ff9b::7f00:1]/`  (RFC6052 well-known prefix)
 *   · 6to4        `http://[2002:7f00:1::]/`   (RFC3056,已由 RFC7526 废弃)
 *   · IPv4-compat `http://[::7f00:1]/`       (RFC4291,已废弃)
 *   故意不加,理由是危害只有【纵深防御】级别:内置公共 Worker 的 allowlist 是
 *   精确匹配的,误判成公网的地址发过去也只会换一个 400,不会被转发;自建中转则是
 *   用户自己那台机器。而 NAT64→127.0.0.1 这种配置本身病态(IPv6-only 网络里的
 *   NAT64 网关再回环),6to4 与 IPv4-compat 是已废弃标准。
 *   ⚔ 真要根治就别在这里继续枚举地址写法 —— 枚举永远漏得完,这已经是第三轮了
 *   (IPv4-mapped、十进制/十六进制、现在这三类)。正解是把判据换成
 *   「目标必须 ∈ 部署者声明的集合」,而不是猜地址长什么样。
 */
export const isPrivateEndpoint = (raw: string): boolean => {
  let host: string;
  try {
    host = new URL(raw.trim()).hostname.toLowerCase();
  } catch {
    return false;
  }
  // IPv6 字面量在 URL.hostname 里带方括号 (http://[::1]:11434/…)
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host === "0.0.0.0") return true;
  // IPv6 ULA (fc00::/7) 与链路本地 (fe80::/10)
  if (/^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith("fe80:")) return true;

  // IPv4-mapped IPv6 (::ffff:7f00:1 / ::ffff:c0a8:101 / ::ffff:a00:1)。
  // 取回内嵌 IPv4 后交回 isPrivateIpv4 —— 环回、RFC1918 一起判掉。
  // ⚔ 取不回来就【判内网】而不是判公网:本函数的两个出口是「直连」与「经中转」,
  //   误判成公网的代价是地址被发给一台够不着它的机器(还可能带着 ?token=SECRET),
  //   误判成内网的代价只是多一次直连 —— 不对称,所以宁可错向内网。
  const mapped = /^::ffff:(.+)$/.exec(host)?.[1];
  if (mapped) {
    if (mapped.includes(".")) return isPrivateIpv4(mapped); // 少数实现原样保留点分四段
    const groups = mapped.split(":");
    if (groups.length === 2) {
      const hi = Number.parseInt(groups[0], 16);
      const lo = Number.parseInt(groups[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return true;
  }

  return isPrivateIpv4(host);
};

/**
 * 「这个 relayBase 实际指向的是不是内置公共中转」。空 = 内置;⚠ 非空但写的就是
 * 内置地址【也是内置】—— 它是输入框的 placeholder,用户"把默认写明白"是最顺手
 * 的操作,把它当"自建"会绕过 registry.relayWouldServe 的保护:带密钥的自定义
 * 地址被原样发进公共 Worker 的日志。按规范形比,尾斜杠/大小写不改变指向。
 * UI 的两处判据(blur 自动关中转、自定义地址提示文案)与引擎共用这一个。
 */
export const usesBuiltinRelay = (base?: string): boolean => {
  const trimmed = base?.trim();
  return !trimmed || canonicalEndpoint(trimmed) === canonicalEndpoint(LLM_RELAY_BASE);
};

// ============================================================================
// Network-error hint markers
// ============================================================================

/**
 * The marker substring retry.ts keys on to classify a relay-remediation error
 * as NON-retryable (a doomed CORS error must not burn 3 retries). Single source
 * of truth: every message that should get that classification embeds this
 * marker (RELAY_HINT_MESSAGE below + the DeepSeek 403 rewrite in llm.ts) —
 * rewording a message can't silently break the classification.
 */
export const RELAY_HINT_MARKER = "enable 'API Relay'";

// Browser-direct calls to a relay-capable provider hit the CORS wall as a raw
// `TypeError` (no status). withNetworkHint (services/index.ts) rewrites it into
// this message AND attaches `errorHintKey: "errorHintRelay"` — the display layer
// (describeError) swaps the message for the localized translation.errorHintRelay
// text, so this English form only reaches console logs / non-UI consumers.
export const RELAY_HINT_MESSAGE = `Network error (possibly CORS). Please ${RELAY_HINT_MARKER} in API Settings.`;

/**
 * 同 RELAY_HINT_MARKER,但指向另一种补救:地址是【用户自己的】(自建网关 /
 * 本地运行时),中转帮不上忙 —— 内置中转只转发它声明过的官方端点。
 * 同样必须【不可重试】:无 status 的 TypeError 在自填地址上只有两种成因 ——
 * 没回 CORS 头、或地址/服务不可达 —— 两种都不会在几秒内自愈,重试只是把
 * 一个改一行配置就能解决的问题拖成几十秒的 0%。
 */
export const CORS_HINT_MARKER = "endpoint unreachable or CORS-blocked";

export const CORS_HINT_MESSAGE = `Network error — ${CORS_HINT_MARKER}. Check the address, and that the service sends CORS headers.`;

// ============================================================================
// Config value normalization & required-field validation
// ============================================================================

export const normalizePrompt = (value: string | undefined, fallback: string): string => (typeof value === "string" && value.trim() ? value : fallback);

export const normalizeNumber = (value: unknown, fallback: number | undefined): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : (fallback ?? 0);
};

export const requireApiKey = (serviceName: string, apiKey: string | undefined): string => {
  const key = apiKey?.trim();
  if (!key) {
    throw new Error(`${serviceName} API Key is required`);
  }
  return key;
};

export const requireUrl = (serviceName: string, url: string | undefined): string => {
  const endpoint = url?.trim().replace(/\/+$/, "");
  if (!endpoint) {
    throw new Error(`${serviceName} endpoint URL is required`);
  }
  return endpoint;
};

// ============================================================================
// HTTP requests & error handling
// ============================================================================

// 注意:这里【不再】拼接用户提示文案。每个状态码代表的可行动问题由展示层
// 的 describeError(utils/errorUtils.ts)按错误对象的 .status 查 i18n 键
// (translation.errorHint*)生成 —— 纯 TS 的 service 层拿不到 locale,文案烤进
// message 只能双语硬编码,搬到显示侧后由 i18n 覆盖全部 locale。本函数只负责把
// 响应体里的真实错误信息提炼成 `[status] message` 形态。
export const formatHttpError = (data: unknown, status: number): string => {
  const obj = data as Record<string, unknown> | null;
  const errorObj = obj?.error as Record<string, unknown> | string | undefined;

  // Nested: { error: { message: "...", code: 123 } }
  if (errorObj && typeof errorObj === "object") {
    const msg = errorObj.message;
    const code = (typeof errorObj.code === "number" ? errorObj.code : null) ?? status;
    if (typeof msg === "string" && msg.trim()) {
      return `[${code}] ${msg}`;
    }
  }

  // Top-level: { error: "..." } or { message: "..." }
  const topLevel = (typeof errorObj === "string" ? errorObj : null) ?? (typeof obj?.message === "string" ? (obj.message as string) : null);
  if (topLevel?.trim()) {
    return `[${status}] ${topLevel}`;
  }

  return `HTTP error! status: ${status}`;
};

/**
 * Parse a Retry-After header (delta-seconds or HTTP-date form) to milliseconds.
 * Returns undefined for absent/unparsable/non-positive values. Clamped to 120s —
 * a buggy or hostile header must not park the cooldown gate for hours.
 */
export const parseRetryAfterMs = (header: string | null): number | undefined => {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : new Date(header).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(ms, 120_000);
};

/**
 * fetch + JSON parse + ok-check in one call. On non-ok, throws an Error built
 * by formatHttpError (defensively catches JSON parse failures on the error
 * path so a non-JSON error body still produces a clean status-based message).
 */
export const fetchJSON = async (url: string, init?: RequestInit): Promise<unknown> => {
  const response = await fetch(url, init);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    // Attach the HTTP status as a property: retry.ts's classification reads
    // `(error as {status}).status` — without this, isAuthError's 401/403 branch
    // and isRetryableError's `status >= 500 || status === 429` rule NEVER
    // execute in production (only tests fabricated .status), so a relay-forwarded
    // Yandex 401 ("Unauthenticated"/"Unknown api key" — no keyword match) evaded
    // the auth-abort cascade and a deterministic 400 (bad folderId → invalid
    // model URI) burned the full retry budget on every batch.
    const error = Object.assign(new Error(formatHttpError(data, response.status)), { status: response.status });
    // 429: surface the server's own Retry-After so the shared cooldown gate
    // (lib/translation/retry.ts) waits exactly as told instead of guessing.
    if (response.status === 429) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
      if (retryAfterMs !== undefined) Object.assign(error, { retryAfterMs });
    }
    throw error;
  }
  return response.json();
};

// ============================================================================
// Response content extraction
// ============================================================================

// Intrinsic-reasoning models (Perplexity sonar-reasoning-pro, DeepSeek-R1-style
// SKUs on aggregators/self-hosted) inline their chain-of-thought as a leading
// <think>…</think> block INSIDE message.content. That's reasoning, not
// translation — without stripping, paragraphs of English CoT ship as the
// translated line and get persisted in the cache. Anchored to the start so a
// legitimate literal "<think>" later in translated text is never touched.
// (?:…)+ 一口吞掉【连续多个】前导块 —— 单块正则只剥第一个,模型偶发连吐两段
// 思考时第二段会原样进译文。仍锚定串首:正文里合法的字面 "<think>" 永不被碰。
const LEADING_THINK_BLOCK_RE = /^(?:\s*<think>[\s\S]*?<\/think>)+\s*/i;

export class InvalidTranslationResponseError extends Error {}

export const getOpenAICompatContent = (data: unknown, serviceName: string, format?: "mistral"): string => {
  const choice = (data as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }> } | null)?.choices?.[0];
  const content = choice?.message?.content;
  const invalidFormat = () => new InvalidTranslationResponseError(`Invalid response format from ${serviceName} API`);
  if (typeof content !== "string" && (format !== "mistral" || !Array.isArray(content))) throw invalidFormat();
  // finish_reason==="length" = truncated at max_tokens. content is a half
  // translation; returning it would silently poison the cache. Throw with
  // "max_tokens reached" marker → retry.ts treats it as non-retryable.
  if (choice?.finish_reason === "length") {
    throw new Error(`${serviceName} response truncated — max_tokens reached. Raise maxTokens or split input.`);
  }
  if (typeof content === "string") return content.replace(LEADING_THINK_BLOCK_RE, "").trim();
  // Mistral Chat Completions switches from a string to typed chunks when
  // thinking is enabled. Never append nested text under a thinking chunk.
  if (!Array.isArray(content)) throw invalidFormat();
  const chunks: string[] = [];
  for (const chunk of content as unknown[]) {
    if (!chunk || typeof chunk !== "object") throw invalidFormat();
    const { type, text } = chunk as { type?: unknown; text?: unknown };
    if (type === "thinking") continue;
    if (type !== "text" || typeof text !== "string") throw invalidFormat();
    chunks.push(text);
  }
  const translated = chunks.join("").trim();
  if (!translated) throw invalidFormat();
  return translated;
};

export const getClaudeContent = (data: unknown): string => {
  const response = data as { content?: Array<{ type?: string; text?: string }>; stop_reason?: string } | null;
  const contentArray = response?.content;
  if (!Array.isArray(contentArray) || contentArray.length === 0) {
    throw new InvalidTranslationResponseError("Invalid response format from Claude API");
  }
  // Anthropic's equivalent of finish_reason==="length". Claude's max_tokens is
  // hardcoded in the service (Anthropic API requires it); long inputs can still
  // overflow. Same "max_tokens reached" marker → non-retryable in retry.ts.
  if (response?.stop_reason === "max_tokens") {
    throw new Error("Claude response truncated — max_tokens reached. Split input into smaller chunks.");
  }
  const blocks = contentArray.filter((block) => block?.type === "text");
  if (!blocks.length) throw new InvalidTranslationResponseError("Invalid response format from Claude API (no text block found)");
  if (blocks.some((block) => typeof block.text !== "string")) {
    throw new InvalidTranslationResponseError("Invalid response format from Claude API (invalid text block)");
  }
  return blocks.map((block) => block.text).join("").trim();
};
