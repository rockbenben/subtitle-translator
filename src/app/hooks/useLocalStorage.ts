"use client";

import { useSyncExternalStore, useCallback, useRef } from "react";
import { saveToLocalStorage, readLocalStorageRaw, subscribeLocalStorage } from "@/app/utils/localStorageUtils";

// Parse a raw localStorage value to T, falling back when null or invalid JSON.
// Shared between getSnapshot (for read path) and setAndPersist (for functional-
// updater latest-value read — see comment in setAndPersist).
function parseStored<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function useLocalStorage<T>(key: string, defaultValue: T): [T, (value: T | ((prev: T) => T)) => void] {
  // Snapshot the initial defaultValue — callers frequently pass inline
  // object/array literals whose identity changes every render, which would
  // destabilize getSnapshot/getServerSnapshot. First value wins for the
  // lifetime of this hook instance; changing defaultValue after mount is
  // not a supported use case and would need a new hook instance anyway.
  const defaultRef = useRef(defaultValue);

  // useSyncExternalStore requires getSnapshot to return the same reference
  // when the underlying data hasn't changed — otherwise React enters an
  // infinite re-render loop. Cache the parsed value keyed by raw string.
  const cacheRef = useRef<{ raw: string | null; value: T; fallback: T } | null>(null);

  const getSnapshot = useCallback((): T => {
    // readLocalStorageRaw 而非裸 window.localStorage:浏览器阻止存储时属性
    // 访问本身抛 SecurityError,getSnapshot 在渲染期执行 —— 不护住会白屏全站。
    const raw = readLocalStorageRaw(key);
    const fallback = defaultRef.current;
    const cache = cacheRef.current;
    if (cache && cache.raw === raw && cache.fallback === fallback) {
      return cache.value;
    }
    const value = parseStored(raw, fallback);
    cacheRef.current = { raw, value, fallback };
    return value;
  }, [key]);

  const getServerSnapshot = useCallback((): T => defaultRef.current, []);
  const subscribe = useCallback((cb: () => void) => subscribeLocalStorage(key, cb), [key]);

  // React 18+ uses getServerSnapshot during SSR and hydration, then schedules
  // a post-hydration re-render with getSnapshot — hydration-safe by design
  // (replaces the hand-rolled defaultValue + effect + isDirty flag).
  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setAndPersist = useCallback(
    (update: T | ((prev: T) => T)) => {
      // Two functional updates in one tick must read each other's writes, including
      // session-only values when the browser has refused a persistent write.
      const next =
        typeof update === "function"
          ? (update as (prev: T) => T)(parseStored(readLocalStorageRaw(key), defaultRef.current))
          : update;
      saveToLocalStorage(key, next);
    },
    [key],
  );

  return [value, setAndPersist];
}
