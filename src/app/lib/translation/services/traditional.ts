// Translation services - Traditional APIs (GTX, Google, DeepL, Azure)

import type { TranslateTextParams, TranslationService } from "../types";
import { defaultConfigs } from "../registry";
import { getQwenMtLanguageCode, isMethodSupportedForLanguage, isQwenMtLite, tinyLanguage } from "../languages-data";
import { getLanguageName, getQwenMtLiteLanguageError, isValidLanguageValue } from "../utils";
import { fetchJSON, formatHttpError, parseRetryAfterMs, requireApiKey, requireUrl, completeOpenAICompatUrl, PROXY_ENDPOINTS, THIRD_PARTY_ENDPOINTS, getOpenAICompatContent, isGtxLegacyEndpoint } from "./shared";

// DeepL source language: Chinese variants → ZH, Portuguese variants → PT, fil → TL
const DEEPL_SOURCE_MAP: Record<string, string> = {
  "zh-hant": "ZH",
  "pt-br": "PT",
  "pt-pt": "PT",
  fil: "TL",
};

// DeepL target language: zh → ZH-HANS, zh-hant → ZH-HANT, fil → TL
const DEEPL_TARGET_MAP: Record<string, string> = {
  en: "EN-US",
  zh: "ZH-HANS",
  "zh-hant": "ZH-HANT",
  fil: "TL",
};

const toDeepLSource = (lang: string): string => DEEPL_SOURCE_MAP[lang] ?? lang.toUpperCase();

const toDeepLTarget = (lang: string): string => DEEPL_TARGET_MAP[lang] ?? lang.toUpperCase();

// 官方 Translator 认证页原文(learn.microsoft.com):Ocp-Apim-Subscription-Region 对【global
// 资源】optional、对【multi-service / regional 资源】required。我们打的是 global 端点
// (api.cognitive.microsofttranslator.com),却仍一律要求并发送 region —— 因为常见 key
// (multi-service / regional)缺它必错,而 global 资源会忽略这个值(填着无害);default
// region=eastasia 只是占位,真正的 regional/multi-service 用户须填自己资源所在区。
// ⇒ 这是有意的保守默认,不是 bug(依官方原文复核确认)。
const getAzureRegion = (region: string | undefined): string => {
  const value = region?.trim();
  if (!value) {
    throw new Error("Azure Translate region is required");
  }
  return value;
};

// Azure Translator's chosen codes differ from our persistent language IDs for
// some languages. Remap only when sending; keep settings/filenames unchanged.
//   ckb (Kurdish/Sorani) → Azure uses `ku`
// See https://learn.microsoft.com/zh-cn/azure/ai-services/translator/language-support
// for the canonical Azure code table.
const AZURE_LANG_MAP: Record<string, string> = {
  ckb: "ku",
  // Text Translation language table, rechecked 2026-11-09 (both directions).
  lg: "lug",
  rn: "run",
};
const toAzureCode = (lang: string): string => AZURE_LANG_MAP[lang] ?? lang;

// Google's NMT backend uses non-standard codes for some languages. Our master
// list uses `prs` for Dari; Google rejects it (400) but accepts `fa-AF` —
// live-verified 2026-06-07 against translate.googleapis.com in BOTH directions.
// Shared remaps for GTX and Cloud Translation. Their accepted codes differ:
// translate-pa accepts both tw and ak (bidirectional live probe 2026-11-09),
// while Cloud's documented Twi/Akan code is ak. Keep that override Cloud-only.
// tw (Twi) and ak (Akan macrolanguage) are distinct registered subtags, so this
// provider's broader grouping must not rename the internal Twi language ID.
const GOOGLE_LANG_MAP: Record<string, string> = {
  prs: "fa-AF",
};
const toGoogleCode = (lang: string): string => GOOGLE_LANG_MAP[lang] ?? lang;
const toGoogleCloudCode = (lang: string): string => lang === "tw" ? "ak" : toGoogleCode(lang);

// translate-pa is the API gateway behind Google's own website-translation
// widget (Translate Element / te_lib). The legacy translate_a/single?client=gtx
// family fell behind Google's anti-abuse wall in 2026-06: every request 302s
// to google.com/sorry, which the browser surfaces as a CORS error. translate-pa
// is a proper CORS gateway (ACAO reflects Origin, OPTIONS preflight allows
// content-type + x-goog-api-key) and answers 200 even from IPs that
// translate_a walls — all live-verified 2026-06-10, incl. sl=auto.
const GTX_ENDPOINT = "https://translate-pa.googleapis.com/v1/translateHtml";
// Public API key embedded in Google's te_lib loader — same "shared free
// backend" semantics as the old client=gtx param, not a user secret.
const GTX_PUBLIC_KEY = "AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520";

// translateHtml parses input as HTML: raw & / < are treated as markup and can
// derail the translation (live-verified: "5 < 6" mistranslated). Escape on the
// way in; the output keeps entities (&lt; stays &lt;), which index.ts's
// HTML_ENCODING_METHODS pipeline already decodes for gtxFreeAPI.
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Shared error shape for the raw-fetch free services (gtx both gateways, edge):
// .status drives retry.ts's classification + the errorHint i18n keys — without
// it a deterministic 4xx burns the full retry budget (2-60s backoff) per line.
// 429 透传 Retry-After 给共享冷却闸(同 fetchJSON 的契约)。
const httpStatusError = (response: Response): Error => {
  const error = Object.assign(new Error(formatHttpError(null, response.status)), { status: response.status });
  if (response.status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    if (retryAfterMs !== undefined) Object.assign(error, { retryAfterMs });
  }
  return error;
};

// Legacy translate_a gateway (the pre-2026-06 default). Google's anti-abuse
// wall 302s it to google.com/sorry for many IPs now, but the wall is
// IP-reputation-based — some regions/IPs still pass, so it stays selectable
// as an endpoint preset. POST with the text in the form body, NOT a GET query
// param: percent-encoded CJK inflates 9x and the endpoint caps URLs at ~16KB.
//
// STRICTLY ONE LINE PER REQUEST. This protocol was only ever validated
// single-line in this codebase (the pre-chunk line path sent one line per
// request), and whether dt=t preserves \n across a multi-line body is
// unverifiable from behind the abuse wall — don't bet line alignment on it.
// The pipeline schedules this endpoint in its bounded per-line path. A
// multi-line unit (for example a JSON value) stays sequential within its slot.
const gtxLegacy = async (endpoint: string, params: Parameters<TranslationService>[0]): Promise<string> => {
  const { text, targetLanguage, sourceLanguage } = params;
  const apiEndpoint = `${endpoint}?client=gtx&sl=${toGoogleCode(sourceLanguage)}&tl=${toGoogleCode(targetLanguage)}&dt=t`;

  const requestOne = async (line: string): Promise<string> => {
    const response = await fetch(apiEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `q=${encodeURIComponent(line)}`,
      signal: params.signal,
    });
    if (!response.ok) throw httpStatusError(response);

    const data = await response.json();
    // Legacy shape: data[0] = Array<[translated, original, ...]>. A non-array
    // root means a 200-OK that ISN'T a translation (auth wall / shape drift):
    // THROW (like every sibling MT service) so retry + soft-fill-with-original
    // runs. Returning "" here instead silently blanks the line — and across a
    // multi-line chunk the all-"" join is truthy, so index.ts ships it as a
    // cached "success" (total silent data loss; also breaks this path's own
    // "a failed line rejects the whole chunk" contract).
    if (!Array.isArray(data?.[0])) throw new Error("Invalid response format from Google Translate (gtx)");
    return data[0].map((part: unknown) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : "")).join("");
  };

  const lines = text.split("\n");
  if (lines.length === 1) return requestOne(text);
  const results: string[] = [];
  for (const line of lines) {
    params.signal?.throwIfAborted();
    results.push(line.trim() ? await requestOne(line) : line);
  }
  return results.join("\n");
};

export const gtxFreeAPI: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, url } = params;
  // Gateway switch by URL shape: /translate_a/ → legacy form protocol
  // (official legacy host or a user-hosted mirror); anything else → the
  // translate-pa array protocol (official default or a same-protocol mirror).
  const endpoint = url?.trim() || GTX_ENDPOINT;
  if (isGtxLegacyEndpoint(endpoint)) return gtxLegacy(endpoint, params);

  // HTML semantics collapse \n to spaces (live-verified), which would wreck
  // the multi-line chunk path. translateHtml natively takes an ARRAY of texts,
  // so send one element per line and rejoin. Blank elements 400
  // ("invalid argument") — skip them and re-insert by position.
  const lines = text.split("\n");
  const sentIndices: number[] = [];
  const payload: string[] = [];
  lines.forEach((line, i) => {
    if (line.trim()) {
      sentIndices.push(i);
      payload.push(escapeHtml(line));
    }
  });
  if (payload.length === 0) return text;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json+protobuf", "X-Goog-API-Key": GTX_PUBLIC_KEY },
    body: JSON.stringify([[payload, toGoogleCode(sourceLanguage), toGoogleCode(targetLanguage)], "te_lib"]),
    signal: params.signal,
  });
  if (!response.ok) throw httpStatusError(response);

  const data = await response.json();
  // Response: data[0] = translations array, parallel to the request payload
  // (data[1] = detected source langs, only present with sl=auto). A non-array
  // root means a 200-OK that ISN'T a translation (auth wall / shape drift):
  // THROW (like every sibling MT service) so retry + soft-fill-with-original
  // runs. Falling back to "" per line silently blanks EVERY sent line — and the
  // all-"" join is truthy, so index.ts ships the blanked chunk as a cached
  // "success" (total, silent data loss the user only sees on opening the file).
  if (!Array.isArray(data?.[0])) throw new Error("Invalid response format from Google Translate (gtx)");
  const translated = data[0];
  const out = [...lines];
  sentIndices.forEach((lineIdx, j) => {
    // Parallel-array contract: one string per sent line. A SHORT array
    // (translated[j] === undefined) or a HOLEY one (a non-string element) must
    // THROW like the non-array guard above — not fall back to "". Blanking only
    // the affected line(s) while the other lines stay populated makes the
    // out.join("\n") truthy, so index.ts ships the chunk as a cached "success"
    // (silent, persisted data loss the user only sees on opening the file).
    // Throwing routes the whole chunk through retry + soft-fill-with-original,
    // matching every sibling MT service's "a bad response rejects the chunk".
    const t = translated[j];
    if (typeof t !== "string") {
      throw new Error("Invalid response format from Google Translate (gtx) — missing translation for a sent line");
    }
    out[lineIdx] = t;
  });
  return out.join("\n");
};

// ===== Edge API (Free) — Microsoft Edge's built-in translator backend =====
// 免费、免 key、免 auth 的 Edge 云端翻译口：POST edge.microsoft.com/translate/translatetext。
// 引擎仍是 Azure Translator，所以复用 toAzureCode 码位重映射（ckb→ku）与 languages-data 的
// AZURE_UNSUPPORTED 语言表；master 裸码（zh / zh-hant）实测原样可用。浏览器可直连（ACAO:*，
// OPTIONS 预检 204 放行 content-type），且无需 UA（浏览器本来也设不了 UA）⇒ 零配置路径照常。
// ⚠ 已迁到此口：老的 `/translate/auth`（铸 10 分钟 JWT）→ api-edge 两步流【已被换掉】——
//   auth 口四变体（Edg UA/无 UA/尾斜杠/POST）一律 404（是 404 而非 geo-403，像路由移除不是地域封锁），
//   /translatetext 本机实测 200 直接回译文。此前"疑似 CN 地域不可达"的判断据此更正为接口更换。
// ⚠ 已知差异：emoji 本体原样保留（en→ja/th/ar/my/km/ne/si/am 逐条实测），但【由 ZWJ 拼成
//   的连字族会被拆开】（`👨‍👩‍👧` → `👨 👩 👧`，插了空格）；`<tag>`、`\n` 原样保留、
//   `&` 当普通词处理。这都不在我们可控范围内。（「emoji 翻成 `??`」那种降级已复现不出，
//   gtx 与这口都一样。）
export const EDGE_TRANSLATE_ENDPOINT = "https://edge.microsoft.com/translate/translatetext";

export const edgeFreeAPI: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, signal } = params;
  // Edge backend = Azure Translator → reuse the Azure code remaps (ckb → ku).
  const target = toAzureCode(targetLanguage);
  // auto 传空 from=（实测走自动检测，回 detectedLanguage）。
  const source = sourceLanguage !== "auto" ? toAzureCode(sourceLanguage) : "";
  const url = `${EDGE_TRANSLATE_ENDPOINT}?from=${encodeURIComponent(source)}&to=${encodeURIComponent(target)}&isEnterpriseClient=false`;
  // Body 是纯字符串数组（该口按数组收多条；本服务沿用逐行单值调用，一条一批）。
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([text]),
    signal,
  });
  if (!response.ok) throw httpStatusError(response);

  const data = (await response.json()) as Array<{ translations?: Array<{ text?: string }> }> | null;
  const translatedText = data?.[0]?.translations?.[0]?.text;
  if (typeof translatedText !== "string") {
    throw new Error("Invalid response format from Edge Translate");
  }
  return translatedText;
};

export const google: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, apiKey } = params;
  const key = requireApiKey("Google Translate", apiKey);
  const requestBody = {
    q: text,
    target: toGoogleCloudCode(targetLanguage),
    ...(sourceLanguage !== "auto" && { source: toGoogleCloudCode(sourceLanguage) }),
  };

  const data = (await fetchJSON(`https://translation.googleapis.com/language/translate/v2?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: params.signal,
  })) as { data?: { translations?: Array<{ translatedText?: string }> } } | null;
  // A 200-OK with an unexpected/empty body would throw a raw TypeError (no
  // status → wrongly retried). Guard the shape and throw a definitive error.
  const translatedText = data?.data?.translations?.[0]?.translatedText;
  if (typeof translatedText !== "string") {
    throw new Error("Invalid response format from Google Translate");
  }
  return translatedText;
};

export const deepl: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, url, apiKey } = params;
  const key = requireApiKey("DeepL", apiKey);
  const requestBody = {
    text,
    target_lang: toDeepLTarget(targetLanguage),
    authKey: key,
    tag_handling: "html",
    ...(sourceLanguage !== "auto" && { source_lang: toDeepLSource(sourceLanguage) }),
  };

  // url?.trim():纯空白 URL(" ")是 truthy,fetch(" ") 会解析到当前页面,
  // 返回的 HTML 让 ok 路径的 response.json() 抛无 status 的 SyntaxError ——
  // 被当可重试错误烧光重试预算,还报 "Unexpected token '<'" 而非回落默认端点。
  const data = (await fetchJSON(url?.trim() || PROXY_ENDPOINTS.deepl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: params.signal,
  })) as { translations?: Array<{ text?: string }> } | null;
  const translatedText = data?.translations?.[0]?.text;
  if (typeof translatedText !== "string") {
    throw new Error("Invalid response format from DeepL");
  }
  return translatedText;
};

export const deeplx: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, url } = params;
  const requestBody = {
    text,
    target_lang: toDeepLTarget(targetLanguage),
    ...(sourceLanguage !== "auto" && { source_lang: toDeepLSource(sourceLanguage) }),
  };

  // url?.trim() 同 deepl:空白 URL 回落默认端点而非劫持到当前页面。
  const data = (await fetchJSON(url?.trim() || THIRD_PARTY_ENDPOINTS.deeplx, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: params.signal,
  })) as { data?: string } | null;
  // Self-hosted DeepLX forks / proxies can 200 with a non-string `data` (array,
  // object) or a null body. Guard like the sibling MT services above, else a
  // truthy non-string slips past index.ts's `!translatedText` check into the
  // cache + downstream string ops, and a null body throws a status-less
  // TypeError that gets wrongly retried.
  const translatedText = data?.data;
  if (typeof translatedText !== "string") {
    throw new Error("Invalid response format from DeepLX");
  }
  return translatedText;
};

export const azure: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, apiKey, region } = params;
  const azureTarget = toAzureCode(targetLanguage);
  const azureSource = sourceLanguage !== "auto" ? toAzureCode(sourceLanguage) : null;
  const apiEndpoint = `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=${azureTarget}${azureSource ? `&from=${azureSource}` : ""}`;

  const key = requireApiKey("Azure Translate", apiKey);
  const resolvedRegion = getAzureRegion(region);

  const data = (await fetchJSON(apiEndpoint, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key,
      "Ocp-Apim-Subscription-Region": resolvedRegion,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([{ Text: text }]),
    signal: params.signal,
  })) as Array<{ translations?: Array<{ text?: string }> }> | null;
  const translatedText = data?.[0]?.translations?.[0]?.text;
  if (typeof translatedText !== "string") {
    throw new Error("Invalid response format from Azure Translate");
  }
  return translatedText;
};

export const qwenMt: TranslationService = async (params) => {
  const { text, targetLanguage, sourceLanguage, apiKey, url, model, domains, glossaryTerms } = params;

  const key = requireApiKey("Qwen-MT", apiKey);
  const apiUrl = completeOpenAICompatUrl(url?.trim() || defaultConfigs.qwenMt.url!);

  const requestModel = model || defaultConfigs.qwenMt.model!;
  if (isQwenMtLite("qwenMt", requestModel)) {
    const error = getQwenMtLiteLanguageError(sourceLanguage, targetLanguage);
    if (error) throw new Error(error);
  }

  const sourceLangCode = getQwenMtLanguageCode(sourceLanguage);
  const targetLangCode = getQwenMtLanguageCode(targetLanguage);

  const translationOptions: Record<string, unknown> = {
    source_lang: sourceLangCode,
    target_lang: targetLangCode,
  };

  if (domains && domains.trim()) {
    translationOptions.domains = domains.trim();
  }

  // Native terminology intervention — the model applies the terms in-context
  // (prevents mistranslation, unlike the post-hoc leak-through which only
  // fixes verbatim leftovers). Omit entirely when empty.
  if (glossaryTerms && glossaryTerms.length > 0) {
    translationOptions.terms = glossaryTerms;
  }

  const data = await fetchJSON(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: text }],
      model: requestModel,
      translation_options: translationOptions,
      stream: false,
    }),
    signal: params.signal,
  });
  return getOpenAICompatContent(data, "Qwen-MT");
};

function tinyHtmlTags(line: string) {
  if (!line.includes("<") || /[{}%\r\n]|~~/.test(line)) return;
  const tags = line.match(/<[^<>]*>|[<>]/g);
  if (!tags || !/\p{L}/u.test(line.replace(/<[^<>]*>/g, ""))) return;
  const stack: string[] = [];
  for (const tag of tags) {
    const match = /^<(\/?)(b|i|u|s|spoiler|blockquote|code|pre|a|emoji)>$/.exec(tag);
    if (/^<a href="[^"]*">$/.test(tag)) stack.push("a");
    else if (!match) return;
    else if (!match[1]) stack.push(match[2]);
    else if (stack.pop() !== match[2]) return;
  }
  if (!stack.length) return tags;
}

export const tinytranslate: TranslationService = async ({ sourceLanguage, targetLanguage, text, signal }) => {
  const source = tinyLanguage(sourceLanguage);
  const target = tinyLanguage(targetLanguage);
  if (!source || !target || source === target) throw new Error(`TinyTranslate does not support ${sourceLanguage} → ${targetLanguage}`);
  const { translate } = await import("../tiny");
  const variant = targetLanguage === "zh-hant" || targetLanguage === "pt-pt" ? 1 : 0;
  const infer = async (content: string) => (await translate(source, target, content, signal, variant)).trim();
  const lines = text.split(/(\r\n?|\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    const tags = tinyHtmlTags(line);
    if (tags) {
      const result = await infer(line.trim());
      const outputTags = tinyHtmlTags(result);
      if (outputTags?.length === tags.length && tags.every((tag, j) => tag === outputTags[j])) {
        lines[i] = line.replace(line.trim(), () => result);
        continue;
      }
    }
    const parts = line.split(/(~~|<\/?[a-zA-Z][^<>]*>)/);
    for (let j = 0; j < parts.length; j += 2) {
      const content = parts[j].trim();
      if (!/\p{L}/u.test(content)) continue;
      const result = await infer(content);
      if (!result || /[\r\n]|<\/?[a-zA-Z][^<>]*>/.test(result)) throw new Error("Invalid TinyTranslate line");
      parts[j] = parts[j].replace(content, () => result);
    }
    lines[i] = parts.join("");
  }
  return lines.join("");
};

// ─── TranslateGemma ─────────────────────────────────────────────────────────
// Google's TranslateGemma family — translation-specialized Gemma derivative.
// Categorized as machine-translation (not LLM) because it's purely seq2seq:
// no context-aware translation, no system/user prompts, only one task per call.
// Supported-language denylist lives in languages-data.ts (UNSUPPORTED_LANGS).

// Only declare codes/names that DIFFER from our standard languages-data
// (region-script variants where TranslateGemma uses BCP-47 form, plus a few
// short-name variants). Any code not listed passes through using its `value`
// as-is and `languages[].name` for the prompt name. Adding a new TranslateGemma
// override here is the only place to touch — no parallel LANG_INFO to maintain.
// null 原型:语言代码是外部输入(CLI 参数/导入的设置文件),字面量对象会让
// `TRANSLATEGEMMA_OVERRIDES["constructor"]` 返回 Object 函数而不是 undefined。
const TRANSLATEGEMMA_OVERRIDES: Record<string, { code?: string; name?: string }> = Object.assign(Object.create(null), {
  zh: { code: "zh-Hans", name: "Chinese" }, // ours: "Chinese (Simplified)"
  "zh-hant": { code: "zh-Hant", name: "Chinese" }, // ours: "Chinese (Traditional)"
  "pt-br": { code: "pt-BR", name: "Portuguese" }, // ours: "Portuguese (Brazil)"
  "pt-pt": { code: "pt-PT", name: "Portuguese" }, // ours: "Portuguese (Portugal)"
  fil: { code: "fil-PH", name: "Filipino" }, // ours: "Filipino (Tagalog)"
});

// Defense-in-depth: validate 已按 UNSUPPORTED_LANGS.translategemma 整表拦掉不支持的
// 代码（`auto` 另走 REQUIRES_EXPLICIT_SOURCE），before we get here, but a future code
// path (direct API consumer, CLI, etc.) could bypass it. Throws with bilingual message
// for direct visibility.
const getTranslategemmaLangInfo = (code: string): { code: string; name: string } => {
  if (code === "auto") {
    throw new Error("TranslateGemma requires an explicit source language (auto-detect not supported). / TranslateGemma 不支持自动检测源语言，请明确选择源语言。");
  }
  // 同 getMilmmtLangName:先查在不在语言表里 —— denylist 是派生的,表外代码
  // 两个集合都不在,只查 isMethodSupportedForLanguage 就是 fail-open。
  if (!isValidLanguageValue(code) || !isMethodSupportedForLanguage("translategemma", code)) {
    throw new Error(`TranslateGemma does not support language code "${code}". / TranslateGemma 不支持该语言代码：${code}`);
  }
  const override = TRANSLATEGEMMA_OVERRIDES[code];
  return {
    code: override?.code ?? code,
    name: override?.name ?? getLanguageName(code),
  };
};

// Verbatim re-rendering of TranslateGemma's chat template (text path). We do
// it ourselves so we can POST to /v1/completions instead of /v1/chat/completions
// — bypassing servers (notably LM Studio) that flatten our multimodal content
// array per OpenAI's text-model spec, stripping `source_lang_code`/`target_lang_code`
// before the model's jinja runs. The pre-rendered prompt is for runtimes that
// accept raw completions without templating; OpenAI compatibility alone is not
// enough. See RAW_PROMPT_RUNTIME_ENDPOINTS in catalog.ts.
const buildTranslategemmaPrompt = (source: { code: string; name: string }, target: { code: string; name: string }, text: string): string => {
  return `<bos><start_of_turn>user
You are a professional ${source.name} (${source.code}) to ${target.name} (${target.code}) translator. Your goal is to accurately convey the meaning and nuances of the original ${source.name} text while adhering to ${target.name} grammar, vocabulary, and cultural sensitivities.
Produce only the ${target.name} translation, without any additional explanations or commentary. Please translate the following ${source.name} text into ${target.name}:


${text.trim()}<end_of_turn>
<start_of_turn>model
`;
};

// Both local MT models are invoked one source segment per request — neither
// registry entry sets chunkSize, so the pipeline ALWAYS takes the line-by-line
// path. Their model cards define the output as a single string and document no
// candidate-list behavior. But TranslateGemma 4B, prompted off its native chat
// template (we pre-render to /v1/completions to survive LM Studio), spills a
// newline-separated list of synonyms for short/ambiguous inputs (可能 / 也许 /
// 大概 / 八成 / 好像); MiLMMT, being a raw-completion model, can likewise keep
// going after its answer. Left verbatim, that multi-line block lands in ONE
// line-slot and downstream assembly renders it as several lines, shifting
// bilingual/subtitle output — so we keep only the first non-empty candidate.
//
// 无条件折叠是【安全的】,因为 localCompletionsTranslate 保证送进来的源文本
// 恒为单行(多行值在那里被拆成逐行往返)。曾经这里带过一个 `source` 参数、
// 「源是多行就原样返回」—— 那是在修同一个 bug 的半路上:它保住了内容,却把
// 一个结构上无效的提示词继续发出去(见 localCompletionsTranslate 的拆行注释),
// 而且判据用的是【未 trim 的】源文,与提示词构造里的 `text.trim()` 错配:
// 一个尾随换行的单行值("Loading…\n",i18n 里再普通不过)会让折叠静默失效,
// 同样两个字节一致的请求得到两种后处理,决定权在一个根本没到模型的字符上。
export const firstTranslationCandidate = (raw: string): string => {
  return (
    raw
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
};

// Endpoint chips store a Chat URL. For raw-compatible runtimes such as
// Rapid-MLX, use its sibling /v1/completions, where the pre-rendered prompt is
// passed through instead of being wrapped in a chat template.
//
// ⚠ 【改 pathname,别对整串做 $ 锚定的正则替换】。completeOpenAICompatUrl 刻意
// 把路径插在 search 之前(见 shared.ts 的注释),所以一个带查询串的自建网关
// (`https://gw.tld/?token=SECRET` —— sanitizeSettings 明确保留这种形状)补全后
// 是 `…/v1/chat/completions?token=SECRET`,`$` 永远匹配不上 → 裸补全请求体
// (只有 prompt、没有 messages)被打到 chat 端点:严格运行时 400,宽松运行时
// 给预渲染好的提示词【再套一层 chat template】—— 正是这整条路径存在的理由。
const toCompletionsEndpoint = (u: string): string => {
  try {
    const parsed = new URL(u);
    parsed.pathname = parsed.pathname.replace(/\/chat\/completions$/, "/completions");
    return parsed.toString();
  } catch {
    // 解析不了就退回字面替换,交给 fetch 去报更清楚的错(同 completeOpenAICompatUrl)
    return u.replace(/\/chat\/completions$/, "/completions");
  }
};

// ─── Local self-hosted MT weights: shared /v1/completions path ───────────────
// TranslateGemma and MiLMMT each use a fixed prompt and greedy decoding, one
// source segment per request. See catalog.ts for the raw completion presets
// (including Rapid-MLX but not Ollama, whose Modelfile would wrap the prompt).
// Both must pre-render that prompt and POST to
// /v1/completions rather than /v1/chat/completions — each for its own reason,
// see the two builders — after which everything (URL rewrite, optional bearer,
// input-scaled max_tokens, truncation guard, candidate collapsing) is
// identical. One function on purpose: a second hand-written copy is exactly how
// the max_tokens / finish_reason hardening below ends up applying to only one.
const localCompletionsTranslate = async (opts: { serviceName: string; params: TranslateTextParams; buildPrompt: (line: string) => string; stop: string[] }): Promise<string> => {
  const { serviceName, params, buildPrompt, stop } = opts;
  const { url, apiKey, model, text } = params;
  const apiEndpoint = completeOpenAICompatUrl(requireUrl(serviceName, url));
  const completionsUrl = toCompletionsEndpoint(apiEndpoint);

  // Local LM Studio / llama.cpp typically don't require a key — only attach
  // Authorization when the user provides one (hosted setups, gated proxies).
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  // 清空模型名 = 【用运行时当前加载的那个】，字段留空就不发 model。
  // 这是本地服务器必需的逃生口：模型 id 由运行时决定（LM Studio 与
  // Ollama / llama.cpp 各报各的，量化后缀也会进去），注册表里那个默认值
  // 只是个猜测，猜错就是 404。默认值仍然生效 —— 它由 migrateConfig
  // 写进 config，新用户照常拿到；只有【用户亲手清空】才会不发。
  // ⚠ 曾经写的是 `model?.trim() || defaultConfigs.X.model`：用户清空后
  // 界面显示空、线上照发默认名，“用当前加载的模型”这个最自然的自救
  // 动作直接失效，而且无从察觉。语义与 Custom (llm) 对齐。
  const effectiveModel = model?.trim();

  const requestOne = async (line: string): Promise<string> => {
    // Cap the output budget to ~2× the input length (+headroom), clamped to
    // [64, 2048]. A translation never legitimately runs much longer than its
    // source, so this generous ceiling is invisible on the happy path. Its real
    // job is bounding the WORST case: greedy decoding (temperature 0, no
    // sampling to escape a loop) on out-of-distribution input — most often a
    // source-language mismatch, since neither model has auto-detect and both
    // bake the declared source language into the prompt — can fail to emit its
    // stop token and run away toward the token budget. At a flat 2048 on a local
    // 12B (a few tok/s), that runaway burns the FULL per-request timeout
    // (180–300s) before aborting. Scaling the cap to the input means a runaway
    // hits finish_reason==="length" in seconds → the "max_tokens reached"
    // soft-fail fires fast instead of grinding for minutes. Genuinely long
    // inputs (≥~1KB) still get the full 2048 (clamp).
    const maxTokens = Math.min(2048, Math.max(64, Math.ceil(line.length * 2) + 32));

    const requestBody: Record<string, unknown> = {
      prompt: buildPrompt(line),
      // Hardcoded greedy decoding — both model cards document exactly one recipe
      // (TranslateGemma `do_sample=False`, MiLMMT `temperature=0, top_k=1`).
      // Sent explicitly so OpenAI-compat servers (LM Studio etc.) don't fall back
      // to their UI default temperature.
      temperature: 0,
      max_tokens: maxTokens,
      stop,
    };
    if (effectiveModel) requestBody.model = effectiveModel;

    const data = await fetchJSON(completionsUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: params.signal,
    });

    const choice = (data as { choices?: Array<{ text?: string; finish_reason?: string }> } | null)?.choices?.[0];
    const responseText = choice?.text;
    if (typeof responseText !== "string") {
      throw new Error(`Invalid response format from ${serviceName}`);
    }
    // finish_reason === "length" 表示 max_tokens 截断 —— 抛错(让重试/失败面板
    // 接管),否则截断的半截译文被当成功结果返回并缓存,用户无从察觉。
    if (choice?.finish_reason === "length") {
      throw new Error(`${serviceName} output truncated (max_tokens reached) — text too long for one batch`);
    }
    return firstTranslationCandidate(responseText);
  };

  // 【一行进一行出】。两个模型的提示词模板都是【行分隔】的 —— MiLMMT 尤其:
  // 它的重复单元就是 `{语言名}: 文本`,把多行文本整块塞进去,第 2 行起没有语言
  // 标签、与"新的一个字段"无法区分,而这两个模型的指令跟随能力恰恰是被刻意
  // 剥掉的(小米在讨论区原话),认不出那是同一段的延续。实测:模型要么只答第一
  // 行(半个值没了、finish_reason 还是 "stop",截断守卫根本不触发),要么把模板
  // 里的语言标签回显进译文。
  //
  // 字幕与 Markdown 上游已经逐行切好,走不到这里;真正的来源是 JSON 的值
  // (整个值一格,i18n 里带 \n 的多行描述很常见)。拆开逐行往返后行数由构造
  // 保证,候选折叠也重新变得无条件安全 —— 与 gtxLegacy 的
  // "STRICTLY ONE LINE PER REQUEST" 同一条纪律。
  //
  // ⚠ 刻意【串行】,不是 Promise.all:这一个值本来只占外层并发的一个槽位,
  // 并行展开会让 batchSize×N 个请求同时压向本地服务器 —— 而本地服务器多为
  // 单并行槽(llama.cpp 默认 --parallel 1),那正是超时的头号来源。同 chunk
  // 逐行营救的既有取舍。空行原样保留,不发请求(空提示词对模型没有意义)。
  const lines = text.split("\n");
  if (lines.length === 1) return requestOne(text);
  const results: string[] = [];
  for (const line of lines) {
    results.push(line.trim() ? await requestOne(line) : line);
  }
  return results.join("\n");
};

// 采用预渲染 prompt POST 到 /v1/completions：
// 避免本地运行时（如 LM Studio）将结构化 content 展平成字符串导致 chat template 校验失败，
// 统一兼容 LM Studio、llama.cpp、vLLM、HF TGI 等运行时。
export const translategemma: TranslationService = async (params) => {
  const sourceInfo = getTranslategemmaLangInfo(params.sourceLanguage);
  const targetInfo = getTranslategemmaLangInfo(params.targetLanguage);
  return localCompletionsTranslate({
    serviceName: "TranslateGemma",
    params,
    buildPrompt: (line) => buildTranslategemmaPrompt(sourceInfo, targetInfo, line),
    // Hard stop at the turn boundary — without it, some runtimes keep
    // generating past the answer (echoing example pairs, role tokens, etc).
    stop: ["<end_of_turn>"],
  });
};

// ─── MiLMMT-46 (Xiaomi) ─────────────────────────────────────────────────────
// Gemma3-12B post-trained for translation only (arXiv 2608.10812). Same class
// as TranslateGemma — self-hosted seq2seq MT, no context, no glossary — but a
// blunter instrument: Xiaomi state on the model's HF discussion page that
// post-training "largely stripped away" instruction-following and that the
// model "perceives [tags and instructions] as noise rather than commands". So
// the prompt below IS the whole interface; there is nothing a user prompt or a
// system prompt could do here except corrupt the input distribution.
//
// Language-name overrides: the model card closes its supported-language list
// with "Please use the language name specified above", and a handful of those
// names differ from ours. Everything else passes through
// getLanguageName — same "only declare the differences" rule as TranslateGemma.
// 差异项全部列在下面的 MILMMT_LANG_NAMES 里，别在这里数条数。
// ⚠ null 原型。字面量对象继承 Object.prototype,`MILMMT_LANG_NAMES["constructor"]`
// 返回的是 `Object` 函数而不是 undefined,`??` 于是不触发 —— 实测
// `-f constructor` 会把 `function Object() { [native code] }` 拼进提示词。
// 语言代码来自 CLI 参数/导入的设置文件,是外部输入,不能当自家键名用。
// TRANSLATEGEMMA_OVERRIDES 同理(见那边)。
const MILMMT_LANG_NAMES: Record<string, string> = Object.assign(Object.create(null), {
  "pt-br": "Portuguese", // the card lists one undifferentiated "Portuguese"
  "pt-pt": "Portuguese",
  fil: "Tagalog", // ours: "Filipino (Tagalog)"
});

// Defense-in-depth, same as TranslateGemma: validate already blocks `auto` and
// the unsupported codes, but a direct API consumer / CLI path could bypass it.
const getMilmmtLangName = (code: string): string => {
  if (code === "auto") {
    throw new Error("MiLMMT requires an explicit source language (auto-detect not supported). / MiLMMT 不支持自动检测源语言，请明确选择源语言。");
  }
  // ⚠ 两道判据缺一不可。UNSUPPORTED_LANGS.milmmt 是按 master − 允许表【派生】
  // 的,所以【表外】代码两个集合都不在,isMethodSupportedForLanguage 直接放行
  // —— 只查它就是 fail-open。而 CLI 明确允许表外代码透传给服务端判定
  // (scripts/cli.ts 只警告不拦),于是 `-t pt` 会发出 `… to pt:`:模型卡明写
  // "Please use the language name specified above",一个裸代码在那个位置不是
  // 语言名,整份文件按贪心解码计费翻完、写出、exit 0。先查在不在语言表里。
  if (!isValidLanguageValue(code) || !isMethodSupportedForLanguage("milmmt", code)) {
    throw new Error(`MiLMMT does not support language code "${code}". / MiLMMT 不支持该语言代码：${code}`);
  }
  return MILMMT_LANG_NAMES[code] ?? getLanguageName(code);
};

// Verbatim from the model card's "Translation Prompt" block. Deliberately raw:
// no <bos> (`add_bos_token: false`, and the card's transformers example passes
// `add_special_tokens=False`), no turn markers, no trailing space after the
// final colon. The model's own chat template is a pure passthrough
// (`{% for message in messages %}{{ message.content }}{% endfor %}`), so
// /v1/chat/completions would be equivalent IF the runtime used it — but that
// template ships only in the new-format chat_template.jinja (tokenizer_config
// .json has none), which older GGUF converters drop, leaving the runtime to
// guess a Gemma chat template and inject <start_of_turn> markers. Pre-rendering
// to /v1/completions makes the wire format independent of that lottery.
export const buildMilmmtPrompt = (sourceName: string, targetName: string, text: string): string => {
  return `Translate this from ${sourceName} to ${targetName}:\n${sourceName}: ${text.trim()}\n${targetName}:`;
};

export const milmmt: TranslationService = async (params) => {
  const sourceName = getMilmmtLangName(params.sourceLanguage);
  const targetName = getMilmmtLangName(params.targetLanguage);
  return localCompletionsTranslate({
    serviceName: "MiLMMT",
    params,
    buildPrompt: (line) => buildMilmmtPrompt(sourceName, targetName, line),
    // A completion-style prompt with no turn markers invites the classic
    // base-model failure: after answering, keep going and fabricate the NEXT
    // example. `<eos>` normally lands first; when it doesn't, these stop the
    // runaway immediately instead of grinding to max_tokens and discarding a
    // perfectly good first line.
    //
    // 三条都是【模板自己的重复单元】,所以只可能在一句完整译文【之后】命中:
    //   1. 下一条指令头
    //   2. `\n{源语言名}:` —— 模板的重复单元其实是 `{语言名}: 文本`,续写最常
    //      见的形态是伪造下一对,而不是重来一句 "Translate this from"。漏掉它
    //      实测会让 `甲\n乙\nEnglish: fabricated` 整串流进结果。
    //   3. `<end_of_turn>` —— MiLMMT 是 Gemma3 派生,eos 本应是 `<eos>`,但
    //      GGUF 转换器若没把 Gemma 的 turn token 标成 special,它会以字面量
    //      漏进正文(translategemma 的 stop 里就带着它,这里一并带上不花钱)。
    stop: ["\nTranslate this from", `\n${sourceName}:`, "<end_of_turn>"],
  });
};
