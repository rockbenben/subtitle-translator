"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button, Collapse, ConfigProvider, Progress, Tooltip, Typography, theme } from "antd";
import { CheckCircleFilled, CloseOutlined, ExclamationCircleFilled, PlayCircleOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import type { BatchRunSummary, RunContextInfo } from "@/app/hooks/useTranslationProgress";
import styles from "./translationProgress.module.css";

const { Text } = Typography;

interface TranslationProgressStripProps {
  /** Whether a translation run is currently in flight */
  isTranslating: boolean;
  /** Progress percentage (0-100) */
  percent: number;
  /** Cancel the in-flight run (requestCancel from the hook) */
  onCancel?: () => void;
  /** Resume or re-run when stopped */
  onResume?: () => void;
  /** Dismiss the held DONE / STOPPED state (resets progress so the strip closes) */
  onDismiss?: () => void;
  /** Batches skip finished files and languages even without a line cache. */
  batch?: boolean;
  /** Whether the line cache is enabled. */
  resumable?: boolean;
  /** Whether multi-language mode is enabled */
  multiLanguageMode?: boolean;
  /** Number of target languages */
  targetLanguageCount?: number;
  /** Lines / items completed so far — rendered as a "current / total" hint */
  currentCount?: number;
  /** Total lines / items — omit (or 0) to hide the hint */
  totalCount?: number;
  /**
   * 本轮有没有失败 —— 行级(hook 的 `failedCount`)【或】整语种级(`failedLangs`)。
   * 进度只知道「每一行都试过了」,不知道有几行是回填原文、哪个语种整个挂了 ——
   * 不传的话一轮有失败的运行会打绿色的「翻译完成」,正压在失败面板上方自相矛盾。
   * 【是布尔不是计数】:数字由失败面板报,同屏两处报同一个数没有意义。
   */
  failed?: boolean;
  /**
   * 本轮是否真的有【行级】失败。用来决定 INCOMPLETE 的标题措辞:
   * `failed` 对文件级失败(批量里某个文件格式不支持 / 解码失败)也为真,而那种
   * 情况下一行都没失败、也没有任何原文被"保留"—— 再打「失败的行已保留原文」
   * 就是在陈述一件没发生的事,而失败面板此时又是空的(没有解释、没有重试入口)。
   */
  lineFailures?: boolean;
  cancelled?: boolean;
  /** Current phase, file, target language and timing from useTranslationProgress */
  runContext?: RunContextInfo;
  /** Localized display label for the currently active target language */
  currentLangLabel?: string;
  /** Multi-file batch completion summary */
  batchSummary?: BatchRunSummary | null;
  /** Embedded live results slot rendered seamlessly inside the running dock */
  children?: ReactNode;
}

const formatElapsed = (sec: number): string => {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
};

/**
 * Craft Studio「一体化翻译运行舱 (Run Dock)」：
 * 三态纯派生自 (isTranslating, cancelled, percent)，没有跨轮竞态：
 *   running = isTranslating
 *   done    = !isTranslating && !cancelled && percent >= 100
 *   stopped = !isTranslating && (cancelled || (0 < percent < 100))
 *   showing = isTranslating || stopped || percent > 0
 *
 * 运行中支持阶段感知（检测 / 翻译 / 限流冷却）、当前文件与语种胶囊、轻量计时器，
 * 并可作为容器承接实时译文流；停止态直接作为可操作续跑凭据，保留缓存承诺与一键续跑。
 */
const TranslationProgressStrip = ({
  isTranslating,
  percent,
  onCancel,
  onResume,
  onDismiss,
  batch = false,
  resumable = true,
  multiLanguageMode = false,
  targetLanguageCount = 0,
  currentCount,
  totalCount,
  failed = false,
  lineFailures = false,
  cancelled = false,
  runContext,
  currentLangLabel,
  batchSummary,
  children,
}: TranslationProgressStripProps) => {
  const t = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const { token } = theme.useToken();
  const [elapsedTick, setElapsedTick] = useState<{ startedAt: number; sec: number } | null>(null);

  const startedAt = runContext?.startedAt;
  useEffect(() => {
    if (!isTranslating || !startedAt) return;
    const timer = setInterval(() => {
      setElapsedTick({ startedAt, sec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) });
    }, 1000);
    return () => clearInterval(timer);
  }, [isTranslating, startedAt]);
  const liveElapsedSec = isTranslating && startedAt && elapsedTick?.startedAt === startedAt ? elapsedTick.sec : 0;

  const done = !isTranslating && !cancelled && percent >= 100;
  const stopped = !isTranslating && (cancelled || (percent > 0 && percent < 100));
  const doneWithFailures = done && failed;

  const timings = runContext?.timings;
  const timingDetails = !isTranslating && timings?.length ? (
    <Collapse
      className={styles.timingDetails}
      size="small"
      defaultActiveKey={[]}
      items={[{
        key: "timings",
        label: tTranslation("translationTimings"),
        children: (
          <ul className={styles.timingList} role="list" aria-label={tTranslation("translationTimings")}>
            {timings.map(({ fileName, targetLanguage, provider, model, elapsedMs, status }, index) => (
              <li key={index} className={styles.timingRow}>
                <div className={styles.timingMeta}>
                  {fileName && <bdi className="font-medium">{fileName}</bdi>}
                  <Text type="secondary" className={styles.timingLanguage}><bdi>{targetLanguage}</bdi></Text>
                  <Text type="secondary"><bdi>{provider}</bdi>{model !== undefined && <> / <bdi>{model ?? tTranslation("serverSelectedModel")}</bdi></>}</Text>
                </div>
                <div className={styles.timingResult}>
                  <Text strong className="tabular-nums">{tTranslation("translationElapsed", { seconds: Math.round(elapsedMs / 10) / 100 })}</Text>
                  {status !== "completed" && (
                    <Text type={status === "failed" ? "danger" : "warning"}>
                      {tTranslation(status === "cancelled" ? "translationStopped" : status === "failed" ? "translationError" : "translateDoneIncomplete")}
                    </Text>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ),
      }]}
    />
  ) : null;

  if (!isTranslating && !stopped && percent <= 0) return timingDetails;

  // Show at least 1% once translation has kicked off, so the bar moves even
  // while the first batch is still in-flight and no lines have returned yet.
  const displayPercent = percent >= 100 ? 100 : percent > 0 ? Math.min(Math.max(1, Math.floor(percent)), 99) : 0;
  const hasCountInfo = typeof currentCount === "number" && typeof totalCount === "number" && totalCount > 0;
  const phase = runContext?.phase ?? (isTranslating ? "translating" : "idle");
  const isRateLimited = isTranslating && phase === "rateLimited";
  const isProbing = isTranslating && phase === "probing";

  const stateAttr = doneWithFailures ? "incomplete" : done ? "done" : stopped ? "stopped" : "running";
  const accent = doneWithFailures || stopped || isRateLimited ? token.colorWarning : done ? token.colorSuccess : token.colorPrimary;

  const headline = doneWithFailures
    ? lineFailures
      ? tTranslation("translateDonePartial")
      : tTranslation("translateDoneIncomplete")
    : done
      ? tTranslation("translateDone")
      : stopped
        ? tTranslation("translationStopped")
        : isProbing
          ? tTranslation("progressProbing")
          : isRateLimited
            ? tTranslation("progressRateLimited")
            : tTranslation("translating");

  const hasFileContext = Boolean(runContext?.fileName && runContext.totalFiles && runContext.totalFiles > 1);
  const hasMultiLangIndex = Boolean(currentLangLabel && runContext?.targetCount && runContext.targetCount > 1);
  const showLangFallback = isTranslating && !hasMultiLangIndex && multiLanguageMode && targetLanguageCount > 0;

  const elapsedDisplaySec = isTranslating ? liveElapsedSec : (runContext?.elapsedSec ?? 0);
  const showLiveElapsed = isTranslating && Boolean(startedAt);

  // 结束态（完成或部分失败）：收成紧凑的一行 Craft Studio 状态条。
  // 跑完但有软失败：不留任何「已完成」的信号（无进度条、无百分比、无计数、无任何数字），
  // 避免与下方 TranslateFailurePanel 的计数和行动重复或自相矛盾。
  if (done) {
    return (<>
      <div
        role="status"
        aria-live="polite"
        data-state={stateAttr}
        className={styles.dockCompact}
        style={{
          borderColor: doneWithFailures ? token.colorWarningBorder : token.colorSuccessBorder,
          borderInlineStart: `3px solid ${accent}`,
          marginTop: 12,
        }}>
        <span className={styles.compactMain}>
          {doneWithFailures ? (
            <ExclamationCircleFilled aria-hidden style={{ color: token.colorWarning, fontSize: 15, flexShrink: 0 }} />
          ) : (
            <CheckCircleFilled aria-hidden style={{ color: token.colorSuccess, fontSize: 15, flexShrink: 0 }} />
          )}
          <Text strong style={{ fontSize: 13 }}>
            {headline}
          </Text>
          {!doneWithFailures && (
            <span className={styles.contextPills}>
              <span dir="ltr" className={styles.contextPill}>
                <span className={styles.pillCount}>100%</span>
              </span>
              {hasCountInfo && (
                <span dir="ltr" className={styles.contextPill}>
                  <span className={styles.pillCount}>
                    {currentCount} / {totalCount}
                  </span>
                </span>
              )}
              {elapsedDisplaySec > 0 && (
                <span dir="ltr" className={styles.contextPill}>
                  <span className={styles.pillCount}>{formatElapsed(elapsedDisplaySec)}</span>
                </span>
              )}
              {batchSummary && batchSummary.totalFiles > 1 && (
                <span className={styles.contextPill}>{tTranslation("batchProcessed", { count: batchSummary.succeededFiles })}</span>
              )}
            </span>
          )}
        </span>
        {onDismiss && (
          <Tooltip title={tTranslation("dismiss")}>
            <Button size="small" type="text" icon={<CloseOutlined aria-hidden />} onClick={onDismiss} aria-label={tTranslation("dismiss")} style={{ flexShrink: 0 }} />
          </Tooltip>
        )}
      </div>
      {timingDetails}
    </>);
  }

  const hintText = isRateLimited
    ? tTranslation("rateLimitCooldown")
    : !resumable
      ? null
      : stopped
        ? tTranslation("resumeFromCache")
        : tTranslation("cancelKeepsProgress");

  return (<>
    <div
      role="status"
      aria-live="polite"
      data-state={stateAttr}
      className={styles.dock}
      style={{
        borderColor: stopped || isRateLimited ? token.colorWarningBorder : undefined,
        borderInlineStart: `3px solid ${accent}`,
        marginTop: 12,
      }}>
      <div className={styles.dockBody}>
        <div className={styles.headerRow}>
          <span className={styles.titleGroup}>
            <span className={styles.statusGroup}>
              <span
                aria-hidden
                className={`${styles.statusDot}${isTranslating ? ` ${styles.statusDotPulse}` : ""}`}
                style={{ background: accent }}
              />
              <Text strong style={{ fontSize: 13.5 }}>
                {headline}
              </Text>
            </span>
            {(hasFileContext || hasMultiLangIndex || showLangFallback || (stopped && currentLangLabel)) && (
              <span className={styles.contextPills}>
                {hasFileContext && runContext?.fileName && (
                  <Tooltip title={runContext.fileName}>
                    <span className={`${styles.contextPill} ${styles.filePill}`}>
                      <span className={styles.pillLabel}>{runContext.fileName}</span>
                      <span dir="ltr" className={styles.pillCount}>
                        {runContext.fileIndex}/{runContext.totalFiles}
                      </span>
                    </span>
                  </Tooltip>
                )}
                {hasMultiLangIndex && currentLangLabel && (
                  <Tooltip title={currentLangLabel}>
                    <span className={`${styles.contextPill} ${styles.langPill}`}>
                      <span dir="ltr" className={styles.pillCount}>
                        {runContext?.targetIndex}/{runContext?.targetCount}
                      </span>
                      <span className={styles.pillLabel}>{currentLangLabel}</span>
                    </span>
                  </Tooltip>
                )}
                {!hasMultiLangIndex && stopped && currentLangLabel && (
                  <Tooltip title={currentLangLabel}>
                    <span className={`${styles.contextPill} ${styles.langPill}`}>
                      <span className={styles.pillLabel}>{currentLangLabel}</span>
                    </span>
                  </Tooltip>
                )}
                {showLangFallback && (
                  <span className={styles.contextPill}>
                    <span>{tTranslation("multiTranslating")}</span>
                    <span dir="ltr" className={styles.pillCount}>
                      {targetLanguageCount}
                    </span>
                  </span>
                )}
              </span>
            )}
          </span>

          {(hasCountInfo || showLiveElapsed) && (
            <span dir="ltr" className={styles.metricsGroup} aria-live="off">
              {hasCountInfo && (
                <span className={styles.counterText}>
                  {currentCount} / {totalCount}
                </span>
              )}
              {showLiveElapsed && (
                <span className={styles.elapsedText}>{formatElapsed(elapsedDisplaySec)}</span>
              )}
            </span>
          )}
        </div>

        <div className={styles.progressWrap}>
          <Progress
            percent={displayPercent}
            status={stopped || isRateLimited ? "normal" : "active"}
            strokeColor={stopped || isRateLimited ? token.colorWarning : token.colorPrimary}
            showInfo
            format={() => (
              <span dir="ltr" aria-live="off">
                {displayPercent}%
              </span>
            )}
            classNames={{ indicator: `${styles.percentText} font-display` }}
            strokeLinecap="round"
            size={{ height: 6 }}
            style={{ marginBottom: 0, lineHeight: 1 }}
          />
        </div>

        {(hintText || (isTranslating && onCancel) || (stopped && (onResume || onDismiss))) && (
          <div className={styles.footerRow}>
            {hintText ? <span className={styles.hintText}>{hintText}</span> : <span />}
            <span className={styles.actions}>
              {isTranslating ? (
                onCancel && (
                  // 取消【不是】危险动作 —— 已译内容全在缓存里，再点一次就续上。
                  // autoInsertSpace:false 挡掉 antd 给两字中文按钮插的空格（「取 消」)。
                  <ConfigProvider button={{ autoInsertSpace: false }}>
                    <Button size="small" onClick={onCancel}>
                      {t("cancel")}
                    </Button>
                  </ConfigProvider>
                )
              ) : (
                <>
                  {onResume && (
                    <Button type="primary" size="small" icon={<PlayCircleOutlined aria-hidden />} onClick={onResume}>
                      {batch || (multiLanguageMode && targetLanguageCount > 1) || resumable ? tTranslation("resumeTranslation") : tTranslation("retranslate")}
                    </Button>
                  )}
                  {onDismiss && (
                    <Tooltip title={tTranslation("dismiss")}>
                      <Button size="small" type="text" icon={<CloseOutlined aria-hidden />} onClick={onDismiss} aria-label={tTranslation("dismiss")} />
                    </Tooltip>
                  )}
                </>
              )}
            </span>
          </div>
        )}
      </div>

      {isTranslating && children && <div className={styles.liveSlot}>{children}</div>}
    </div>
    {timingDetails}
  </>);
};

export default TranslationProgressStrip;
