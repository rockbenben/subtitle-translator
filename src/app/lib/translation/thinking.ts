import type { ReasoningEffort, ThinkingDirective } from "./types";

export type EffortLevel = ReasoningEffort;

export const STANDARD = ["low", "medium", "high"] as const;
export const WITH_XHIGH = [...STANDARD, "xhigh"] as const;
export const WITH_MAX = [...WITH_XHIGH, "max"] as const;
export const LOW_HIGH_MAX = ["low", "high", "max"] as const;

export type Levels = readonly [EffortLevel, ...EffortLevel[]];
export type ThinkingProtocol = "effort" | "hunyuan" | "thinking-type" | "qianfan" | "qwen" | "openrouter"
  | "adaptive" | "minimax" | "deepseek" | "doubao" | "zhipu" | "gemini";

export type ThinkingScope = {
  variants?: readonly string[];
  workspaceRegions?: readonly string[];
  fixedTemperature?: boolean;
};

type Options = ThinkingScope & { protocol?: ThinkingProtocol };
export type AdjustableThinking = Options & (
  | { levels: Levels; off: "minimum" | "disable" | "enabled" | "omit" | "between_tools" }
  | { levels: readonly []; off: "disable" }
);
type HiddenThinking = ThinkingScope & { reason: "fixed" | "unsupported"; levels?: never; off?: never };
export type ModelThinking = AdjustableThinking | HiddenThinking;

// The first level is the fallback for models that cannot turn thinking off.
export const required = (levels: Levels, options?: Options) => ({ levels, off: "minimum", ...options } as const);
export const optional = (levels: Levels, options?: Options) => ({ levels, off: "disable", ...options } as const);
export const auto = (levels: Levels, options?: Options) => ({ levels, off: "omit", ...options } as const);
export const toggle = { levels: [], off: "disable" } as const;
export const fixed = { reason: "fixed" } as const;
export const unsupported = { reason: "unsupported" } as const;

export type ThinkingPolicy =
  | { kind: "hidden"; reason: HiddenThinking["reason"] | "unverified"; fixedTemperature?: boolean }
  | (AdjustableThinking & { kind: "visible"; custom: boolean; protocol: ThinkingProtocol });
export type ThinkingOption = { value: ThinkingDirective; label: string; stored?: ThinkingDirective };
type ThinkingDecision = {
  action: { type: "omit" | "disable" | "enabled" | "between_tools" } | { type: "level"; level: EffortLevel };
  value: ThinkingDirective;
  directive?: ThinkingDirective;
};

// Resolve persisted and direct input identically. Never translate an obsolete
// choice into a different paid tier. Unknown endpoints always omit all fields.
export function decideThinking(policy: ThinkingPolicy, stored?: ThinkingDirective): ThinkingDecision {
  if (policy.kind === "hidden") return { action: { type: "omit" }, value: "off" };
  const { levels, off, custom } = policy;
  const level = levels.find((item) => item === stored);
  if (level) return { action: { type: "level", level }, value: level, directive: level };
  if (!levels.length && stored === "on" && off !== "omit") return { action: { type: "enabled" }, value: "on", directive: "on" };
  if (off === "omit" || (custom && !(stored === "off" && (off === "disable" || off === "between_tools")))) {
    return { action: { type: "omit" }, value: "auto" };
  }
  if (off === "minimum") {
    const minimum = levels[0];
    return { action: { type: "level", level: minimum }, value: minimum, directive: minimum };
  }
  return { action: { type: off }, value: off === "enabled" ? "on" : "off", directive: custom ? "off" : undefined };
}

const labels = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };

export function thinkingOptions(policy: ThinkingPolicy): ThinkingOption[] {
  if (policy.kind === "hidden") return [];
  const options: ThinkingOption[] = policy.custom || policy.off === "omit" ? [{ value: "auto", label: "Auto" }] : [];
  if (policy.off === "disable" || policy.off === "between_tools") {
    options.push({ value: "off", label: policy.off === "disable" ? "Off" : "Min", stored: policy.custom ? "off" : undefined });
  }
  if (!policy.levels.length && policy.off !== "omit") options.push({ value: "on", label: "On", stored: "on" });
  for (const [i, level] of policy.levels.entries()) {
    const min = i === 0 && policy.off === "minimum";
    options.push({ value: level, label: labels[level] + (min ? " (Min)" : ""), stored: level });
  }
  return options;
}
