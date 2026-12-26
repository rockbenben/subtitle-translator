"use client";

import { useMemo, useDeferredValue } from "react";
import { countTextLines } from "@/app/utils/textUtils";
import { getTextPreview, MAX_CHAR_LENGTH, shouldComputeInWorker } from "@/app/lib/largeTextPolicy";

const compactFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  compactDisplay: "short",
});

// Keep the deferred value separate from the stats passed to child components.
// A previous render of a preview must not keep the entire document alive.
export function useDeferredTextStats(text: string, maxChars = MAX_CHAR_LENGTH) {
  const large = shouldComputeInWorker(text);
  const deferred = useDeferredValue(large ? null : text);
  const deferredText = large || !text ? text : deferred ?? text;

  // Preview the current value immediately so the full document never reaches the DOM.
  const { isTooLong, displayText } = useMemo(() => getTextPreview(text, maxChars), [text, maxChars]);

  const stats = useMemo(() => {
    const totalChars = deferredText.length;
    const totalLines = countTextLines(deferredText);

    return {
      totalLines,
      charCount: compactFormatter.format(totalChars),
      lineCount: compactFormatter.format(totalLines),
    };
  }, [deferredText]);

  return {
    deferredText,
    stats: { ...stats, isTooLong, displayText, isEditable: !isTooLong },
  };
}

export const useTextStats = (text: string, maxChars = MAX_CHAR_LENGTH) =>
  useDeferredTextStats(text, maxChars).stats;
