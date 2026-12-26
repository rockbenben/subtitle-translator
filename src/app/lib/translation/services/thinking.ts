import { nvidiaFields } from "../nvidiaModels";
import { OPENAI_COMPAT_PROVIDERS, resolveThinkingPolicy, type OpenAICompatProviderKey } from "../registry";
import { decideThinking } from "../thinking";
import type { ThinkingDirective, TranslateTextParams } from "../types";

type Body = Record<string, unknown>;

export function buildThinkingExtraBody(service: OpenAICompatProviderKey, params: TranslateTextParams): Body {
  const model = params.model || OPENAI_COMPAT_PROVIDERS[service].defaultModel;
  const policy = resolveThinkingPolicy(service, model, params.url);
  if (policy.kind === "hidden") return {};
  const { action } = decideThinking(policy, params.reasoningEffort);
  if (action.type === "omit") return {};
  const enabled = action.type !== "disable";
  const level = action.type === "level" ? action.level : undefined;
  const thinking = { type: enabled ? "enabled" : "disabled" };
  switch (policy.protocol) {
    case "thinking-type": return { thinking };
    case "qianfan": return { enable_thinking: enabled };
    case "hunyuan": return { reasoning_effort: level ?? "no_think" };
    case "effort": return { reasoning_effort: level ?? "none" };
    case "openrouter": return { reasoning: level ? { effort: level } : { enabled } };
    case "deepseek": return level ? { thinking, reasoning_effort: level } : { thinking };
    case "qwen": return level ? { reasoning_effort: level } : { enable_thinking: enabled };
    case "doubao": return level ? { reasoning_effort: level } : { thinking };
    case "zhipu": return { thinking, reasoning_effort: level };
    case "minimax": return { thinking: { type: "adaptive" }, reasoning_effort: level };
    default: throw new Error(`Unexpected Chat Completions protocol: ${policy.protocol}`);
  }
}

export function buildNvidiaThinkingParams(directive: ThinkingDirective | undefined, model: string, url?: string): Body {
  const { action } = decideThinking(resolveThinkingPolicy("nvidia", model, url), directive);
  const effort = action.type === "level" ? action.level : action.type === "disable" ? "none" : undefined;
  return nvidiaFields(model, effort);
}

export function buildGeminiThinkingConfig(model: string, directive?: ThinkingDirective, url?: string): Body {
  const { action } = decideThinking(resolveThinkingPolicy("gemini", model, url), directive);
  if (action.type === "omit") return {};
  return { thinkingConfig: { thinkingLevel: action.type === "level" ? action.level.toUpperCase() : "MINIMAL" } };
}

export function buildClaudeThinkingBody(model: string, directive?: ThinkingDirective, url?: string): { maxTokens: number; body: Body } {
  const policy = resolveThinkingPolicy("claude", model, url);
  const { action } = decideThinking(policy, directive);
  const adaptive = policy.kind !== "hidden" && policy.protocol === "adaptive";
  if (action.type === "omit") return { maxTokens: adaptive ? 16384 : 8096, body: {} };
  if (action.type === "disable") return { maxTokens: 8096, body: adaptive ? { thinking: { type: "disabled" } } : {} };
  if (action.type === "between_tools") {
    return { maxTokens: 16384, body: { thinking: { type: "between_tools" }, output_config: { effort: "low" } } };
  }
  if (action.type !== "level") throw new Error("Invalid Claude thinking level");
  return { maxTokens: 16384, body: { thinking: { type: "adaptive" }, output_config: { effort: action.level } } };
}
