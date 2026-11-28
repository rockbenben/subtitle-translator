"use client";

import { useCallback, useMemo } from "react";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { TOOL_REGISTRY, type ToolKey } from "@/app/lib/toolRegistry";

const RECENT_TOOLS_KEY = "tools-by-ai-recent-tools";
const PINNED_TOOLS_KEY = "tools-by-ai-pinned-tools";
const MAX_RECENT = 6;
const MAX_PINNED = 8;
const EMPTY_KEYS: ToolKey[] = [];

/**
 * 过滤并去重 localStorage 中存储的 toolKey 列表，防止旧数据/脏数据导致崩溃或坏链。
 */
export function sanitizeToolKeys(raw: unknown): ToolKey[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<ToolKey>();
  const out: ToolKey[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    if (!Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, item)) continue;
    const key = item as ToolKey;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function useRecentTools() {
  const [rawRecent, setRawRecent] = useLocalStorage<ToolKey[]>(RECENT_TOOLS_KEY, EMPTY_KEYS);
  const recentTools = useMemo(() => sanitizeToolKeys(rawRecent).slice(0, MAX_RECENT), [rawRecent]);

  const recordVisit = useCallback(
    (toolKey: ToolKey) => {
      if (!Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, toolKey)) return;
      setRawRecent((prev) => {
        const clean = sanitizeToolKeys(prev);
        if (clean[0] === toolKey) return clean.slice(0, MAX_RECENT);
        return [toolKey, ...clean.filter((k) => k !== toolKey)].slice(0, MAX_RECENT);
      });
    },
    [setRawRecent],
  );

  return { recentTools, recordVisit };
}

export function usePinnedTools() {
  const [rawPinned, setRawPinned] = useLocalStorage<ToolKey[]>(PINNED_TOOLS_KEY, EMPTY_KEYS);
  const pinnedTools = useMemo(() => sanitizeToolKeys(rawPinned).slice(0, MAX_PINNED), [rawPinned]);
  const pinnedSet = useMemo(() => new Set<ToolKey>(pinnedTools), [pinnedTools]);

  const isPinned = useCallback((toolKey: ToolKey) => pinnedSet.has(toolKey), [pinnedSet]);

  const togglePin = useCallback(
    (toolKey: ToolKey) => {
      if (!Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, toolKey)) return;
      setRawPinned((prev) => {
        const clean = sanitizeToolKeys(prev);
        if (clean.includes(toolKey)) {
          return clean.filter((k) => k !== toolKey);
        }
        return [toolKey, ...clean].slice(0, MAX_PINNED);
      });
    },
    [setRawPinned],
  );

  return { pinnedTools, isPinned, togglePin };
}
