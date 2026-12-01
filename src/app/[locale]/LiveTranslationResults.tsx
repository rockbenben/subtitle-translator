"use client";

import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Spin, Tag, Typography, theme } from "antd";
import { ArrowDownOutlined, DownOutlined, UpOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import type { LiveLine, LiveLinesStore } from "@/app/hooks/useTranslationProgress";
import styles from "./subtitleTranslator.module.css";

const { Text } = Typography;

interface LiveTranslationResultsProps {
  /**
   * 实时行的外部 store。传 store 而不是数组:数组要经 TranslationContext 下来,
   * 而那个 context 的 value 每次渲染都是新对象 —— 10 次/秒的 flush 会把整棵
   * 工具树跟着重渲染。订阅只发生在本组件内。
   */
  store: LiveLinesStore;
  /**
   * 本轮【已处理】的行数(进度条的 current)。用来区分两种"面板还是空的":
   * 一行都没处理过 = 还在等第一行;处理过却一行都没成功 = 整轮都在失败。
   */
  processedCount: number;
  /** Render seamlessly inside TranslationProgressStrip without an outer card border */
  embedded?: boolean;
}

/** 单行 —— memo 化:LiveLine 对象在 Map 里身份稳定(只有重发/标失败才换新), */
/** 所以窗口滚动时未变的行整片跳过 re-render,不必为此引入虚拟列表。 */
const LiveRow = memo(({ line, notTranslatedLabel }: { line: LiveLine; notTranslatedLabel: string }) => {
  const { token } = theme.useToken();
  return (
    <div className={styles.liveRow}>
      {/* ⚠ 显示物理源行号(line.line),不是批内序数。正下方的失败面板报的
          就是物理行号,两者同为等宽 #N 样式 —— 各报一套坐标的话,用户
          照着这里跳到"第 12 行"会落在时间轴上。缺映射时(独立值模式)才
          回落到序数。 */}
      <span
        dir="ltr"
        className={`${styles.liveLineNo} font-mono`}
        style={{ color: line.failed ? token.colorWarning : undefined }}>
        #{line.line ?? line.index + 1}
      </span>
      <span dir="auto" className={styles.liveOriginal}>
        {line.original}
      </span>
      {/* 失败行【不】再渲染一行译文:那一行只能是原文的副本(软填约定),
          上下两行一模一样看起来像渲染坏了。琥珀的「未译出」已经说清了。 */}
      <span className={styles.liveTranslationCell}>
        {line.failed ? (
          <Tag color="warning" style={{ margin: 0, fontSize: 11 }}>
            {notTranslatedLabel}
          </Tag>
        ) : (
          <span dir="auto" className={styles.liveTranslation}>
            {line.translation}
          </span>
        )}
      </span>
    </div>
  );
});
LiveRow.displayName = "LiveRow";

/**
 * 展开态子组件：仅在用户展开时挂载并订阅 store。
 * 收起后直接卸载，不占用任何 useSyncExternalStore 订阅，切换目标语言
 * 调用 clearLiveLines() 时也不会在后台重渲染计数徽章；同时通过 unmount
 * 清理保证在上滚冻结时收起不会把 livePausedRef 遗留在 true。
 */
const LiveStreamExpanded = ({
  store,
  processedCount,
  onCollapse,
}: {
  store: LiveLinesStore;
  processedCount: number;
  onCollapse: () => void;
}) => {
  const lines = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const t = useTranslations("SubtitleTranslator");
  const tLive = useTranslations("translation");
  const { token } = theme.useToken();
  const containerRef = useRef<HTMLDivElement>(null);
  const [isPaused, setIsPaused] = useState(false);
  const pausedRef = useRef(false);

  const [prevLen, setPrevLen] = useState(lines.length);
  if (prevLen !== lines.length) {
    setPrevLen(lines.length);
    if (lines.length === 0 && isPaused) {
      setIsPaused(false);
    }
  }

  useEffect(() => {
    pausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(
    () => () => {
      if (pausedRef.current) store.setPaused(false);
    },
    [store],
  );

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const paused = el.scrollHeight - el.scrollTop - el.clientHeight >= 40;
    setIsPaused(paused);
    store.setPaused(paused);
  }, [store]);

  const jumpToLatest = () => {
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setIsPaused(false);
    store.setPaused(false);
  };

  // 冻结期间 lines 的身份不变 → 本 effect 不会跑 → 滚动条不动。
  useEffect(() => {
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const emptyHint = lines.length > 0 ? null : processedCount > 0 ? t("liveNoneSucceeded") : t("liveWaiting");

  return (
    <>
      <div className={styles.liveHeader}>
        <span className={styles.liveHeaderLeft}>
          <Text strong style={{ fontSize: 12.5 }}>
            {tLive("liveResults")}
          </Text>
          {lines.length > 0 && (
            <span dir="ltr" className={`${styles.liveCountBadge} font-mono`}>
              {lines.length}
            </span>
          )}
        </span>
        <Button
          type="text"
          size="small"
          icon={<UpOutlined aria-hidden />}
          aria-expanded={true}
          onClick={onCollapse}
          style={{ fontSize: 12, color: token.colorTextSecondary }}>
          {tLive("liveCollapse")}
        </Button>
      </div>

      <div className={styles.liveViewportWrap}>
        <div
          ref={containerRef}
          onScroll={handleScroll}
          role="region"
          aria-label={tLive("liveResults")}
          className={styles.liveViewport}>
          {emptyHint ? (
            <div
              className={styles.liveEmpty}
              style={{ color: processedCount > 0 ? token.colorWarningText : token.colorTextTertiary }}>
              {processedCount === 0 && <Spin size="small" />}
              <span>{emptyHint}</span>
            </div>
          ) : (
            <div className={styles.liveList}>
              {lines.map((line) => (
                <LiveRow key={line.index} line={line} notTranslatedLabel={tLive("liveNotTranslated")} />
              ))}
            </div>
          )}
        </div>

        {isPaused && lines.length > 0 && (
          <div className={styles.liveJumpFloat}>
            <Button
              size="small"
              shape="round"
              icon={<ArrowDownOutlined aria-hidden />}
              onClick={jumpToLatest}
              className={styles.liveJumpPill}>
              {tLive("liveJumpLatest")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
};

/**
 * 实时翻译结果流 —— 与进度条并行的第二通道:每一行定稿立即出现在这里,
 * 不等整批结束。只读对照面板(行号 | 原文 | 译文),支持折叠收起与上滚冻结。
 */
const LiveTranslationResults = ({ store, processedCount, embedded = false }: LiveTranslationResultsProps) => {
  const tLive = useTranslations("translation");
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useLocalStorage<boolean>("subtitle-translator-liveExpanded", true);

  return (
    <div
      className={embedded ? undefined : styles.liveStandaloneCard}
      style={embedded ? undefined : { marginTop: 12 }}>
      {expanded ? (
        <LiveStreamExpanded store={store} processedCount={processedCount} onCollapse={() => setExpanded(false)} />
      ) : (
        <div className={styles.liveHeader}>
          <span className={styles.liveHeaderLeft}>
            <Text strong style={{ fontSize: 12.5 }}>
              {tLive("liveResults")}
            </Text>
          </span>
          <Button
            type="text"
            size="small"
            icon={<DownOutlined aria-hidden />}
            aria-expanded={false}
            onClick={() => setExpanded(true)}
            style={{ fontSize: 12, color: token.colorTextSecondary }}>
            {tLive("liveExpand")}
          </Button>
        </div>
      )}
    </div>
  );
};

export default LiveTranslationResults;
