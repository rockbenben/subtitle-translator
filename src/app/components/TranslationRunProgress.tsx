"use client";

import dynamic from "next/dynamic";
import { useTranslationContext } from "./TranslationContext";
import TranslationProgressStrip from "./TranslationProgressStrip";

export const loadLiveResults = () => import("./LiveTranslationResults");
const LiveTranslationResults = dynamic(loadLiveResults, { ssr: false });

interface Props {
  tool: "json-translate" | "md-translator" | "subtitle-translator";
  batch: boolean;
  languages: readonly { value: string; label: string }[];
  onResume: () => void;
  onRestart: () => void;
  waitingLabel: string;
  noneSucceededLabel: string;
  reviewConflicts?: boolean;
}

export default function TranslationRunProgress({ tool, batch, languages, onResume, onRestart, waitingLabel, noneSucceededLabel, reviewConflicts }: Props) {
  const {
    isTranslating, runCancelled, progressPercent, progressInfo, runContext, requestCancel, resetProgress, useCache,
    multiLanguageMode, targetLanguages, preserveTargetResults, failedCount, failedLangs, runHadFailures, batchSummary, liveLinesStore,
  } = useTranslationContext();
  const multipleLanguages = multiLanguageMode && targetLanguages.length > 1;
  const showLanguage = multipleLanguages || (runContext.targetCount ?? 0) > 1;
  const currentLangLabel = showLanguage && runContext.targetLang
    ? languages.find((option) => option.value === runContext.targetLang)?.label ?? runContext.targetLang
    : undefined;

  return (
    <TranslationProgressStrip
      cancelled={runCancelled}
      isTranslating={isTranslating}
      percent={progressPercent}
      onCancel={requestCancel}
      onResume={batch || multipleLanguages || preserveTargetResults ? onResume : onRestart}
      batch={batch}
      resumable={useCache}
      onDismiss={resetProgress}
      multiLanguageMode={multiLanguageMode}
      targetLanguageCount={targetLanguages.length}
      failed={reviewConflicts || failedCount > 0 || failedLangs.length > 0 || runHadFailures}
      lineFailures={!reviewConflicts && failedCount > 0}
      currentCount={progressInfo.current}
      totalCount={progressInfo.total}
      runContext={runContext}
      currentLangLabel={currentLangLabel}
      batchSummary={batch ? batchSummary : null}>
      {isTranslating && !batch && (
        <LiveTranslationResults
          storageKey={tool + "-liveExpanded"}
          waitingLabel={waitingLabel}
          noneSucceededLabel={noneSucceededLabel}
          store={liveLinesStore}
          processedCount={progressInfo.current}
        />
      )}
    </TranslationProgressStrip>
  );
}
