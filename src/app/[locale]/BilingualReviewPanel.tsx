"use client";

import PreviewTextArea from "@/app/components/PreviewTextArea";
import { useEffect, useMemo, useState } from "react";
import { Button, Card, Flex, Input, Space, Table, Tag, Tooltip, Typography, theme } from "antd";
import { DownloadOutlined, SearchOutlined, UndoOutlined } from "@ant-design/icons";
import { textAreaSizing, getTextPreview } from "@/app/lib/largeTextPolicy";
import { useTranslations } from "next-intl";
import { formatCueRange, buildReviewPairs, replaceReviewText, type ReviewPair } from "./subtitleCues";
import { useFileExport } from "@/app/hooks/useFileExport";
import { useIsMobile } from "@/app/hooks/useIsMobile";

const { Text } = Typography;

export interface ReviewState {
  edits: Map<number, string>;
  searchQuery?: string;
  onlyEdited?: boolean;
  page?: number;
}

interface Props {
  sourceText: string;
  /** 源字幕格式(sourceFileType) */
  sourceFormat: string | null;
  /** 译文字幕全文(translatedText) */
  translatedText: string;
  /** 译文格式(translatedTextExt) */
  translatedFormat: string | null;
  /** 应用校对结果时同步回页面上的译文(否则主结果与导出的校对稿会不一致) */
  onApply?: (text: string) => void;
  /** 多语言模式下预览的语种；单语言模式不必显示 */
  languageLabel?: string;
  /** 多语言模式下把语种写进校对稿文件名，避免与其它语言的稿件混淆 */
  languageCode?: string;
  /** 有未应用的编辑时通知父组件，避免上方「复制 / 导出」悄悄导出旧译文 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 嵌入一体化结果工作台时去掉外层卡片和重复下载按钮 */
  embedded?: boolean;
  review?: ReviewState;
  onReviewChange?: (review: ReviewState) => void;
  /** 实时回传校对草稿内容与修改条数，供一体化工作台统一复制/导出/切换源码视图 */
  onDraftChange?: (draft: { text: string; editedCount: number } | null) => void;
}

/**
 * 对照校对面板:把源字幕与译文字幕按行序并排(timed 格式按 cue,lrc 按内容
 * 行),支持时间轴展示、搜索定位、只看已修改、单行还原与逐行编辑,
 * 应用后用 replaceReviewText 写回译文字幕(保留时间码/序号/结构)并下载。
 * 解析不出任何行时不渲染。
 */
const BilingualReviewPanel = ({
  sourceText,
  sourceFormat,
  translatedText,
  translatedFormat,
  onApply,
  languageLabel,
  languageCode,
  onDirtyChange,
  embedded = false,
  review: controlledReview,
  onReviewChange,
  onDraftChange,
}: Props) => {
  const t = useTranslations("SubtitleTranslator");
  const { token } = theme.useToken();
  const exportFile = useFileExport();
  const isMobile = useIsMobile();
  const [localReview, setLocalReview] = useState<ReviewState>(() => ({ edits: new Map() }));
  const review = controlledReview ?? localReview;
  const setReview = onReviewChange ?? setLocalReview;
  const { edits, searchQuery = "", onlyEdited = false, page = 1 } = review;

  useEffect(() => {
    onDirtyChange?.(edits.size > 0);
  }, [edits.size, onDirtyChange]);

  // 面板因失败/切换输出模式/清空而卸载时，父组件不能继续以为有未应用修改。
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // 译文变化(重新翻译)时清空编辑与筛选,避免旧状态残留误导
  const [prevTrans, setPrevTrans] = useState(translatedText);
  if (translatedText !== prevTrans) {
    setPrevTrans(translatedText);
    setLocalReview({ edits: new Map() });
  }

  const pairs = useMemo<ReviewPair[]>(
    () => buildReviewPairs(sourceText, sourceFormat, translatedText, translatedFormat),
    [sourceText, sourceFormat, translatedText, translatedFormat],
  );

  const draftText = useMemo(
    () => (onDraftChange && edits.size > 0 ? replaceReviewText(translatedText, translatedFormat ?? "srt", edits) : null),
    [onDraftChange, edits, translatedText, translatedFormat],
  );
  const editedCount = edits.size;

  useEffect(() => {
    onDraftChange?.(draftText !== null ? { text: draftText, editedCount } : null);
  }, [draftText, editedCount, onDraftChange]);

  useEffect(() => () => onDraftChange?.(null), [onDraftChange]);

  const showOnlyEdited = onlyEdited && edits.size > 0;

  const visiblePairs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pairs.filter((p) => {
      if (showOnlyEdited && !edits.has(p.index)) return false;
      if (!q) return true;
      const currentTarget = edits.get(p.index) ?? p.trg;
      return p.src.toLowerCase().includes(q) || currentTarget.toLowerCase().includes(q) || `#${p.index}`.includes(q);
    });
  }, [edits, pairs, searchQuery, showOnlyEdited]);

  if (pairs.length === 0) return null;

  const valueOf = (p: ReviewPair) => edits.get(p.index) ?? p.trg;
  const setEdit = (index: number, val: string, original: string) => {
    const next = new Map(edits);
    if (val === original) next.delete(index);
    else next.set(index, val);
    setReview({ ...review, edits: next, onlyEdited: onlyEdited && next.size > 0 });
  };

  const handleApplyDownload = () => {
    const fmt = translatedFormat ?? "srt";
    const out = replaceReviewText(translatedText, fmt, edits);
    const base = languageCode ? `subtitle_reviewed.${languageCode}` : "subtitle_reviewed";
    onApply?.(out);
    // 编辑已写进下载稿与主结果；不依赖父组件回写 translatedText 后才由
    // prop 变化清空（父组件没刷新时 dirty 会一直停在 true）。
    setReview({ ...review, edits: new Map(), onlyEdited: false });
    void exportFile(out, `${base}.${fmt}`, undefined, t("reviewDownloaded"));
  };

  const totalPages = Math.max(1, Math.ceil(visiblePairs.length / 30));
  const currentPage = Math.min(page, totalPages);

  const columns = [
    // 手机窄屏只留「原文 / 译文」两列；否则译文列会被横向滚动条推到屏幕外，
    // 而校对的主要动作恰恰是改译文。
    {
      title: "#",
      dataIndex: "index",
      width: 148,
      responsive: ["md" as const],
      render: (_: number, p: ReviewPair) => {
        const edited = edits.has(p.index);
        const range = p.startMs !== undefined && p.endMs !== undefined ? formatCueRange(p.startMs, p.endMs) : p.timing;
        return (
          <Flex vertical gap={2}>
            <Space size={6}>
              <span className="font-mono" style={{ fontSize: 12, fontWeight: edited ? 600 : 400, color: edited ? "var(--accent-text)" : token.colorTextSecondary }}>
                #{p.index}
              </span>
              {edited && <span aria-hidden style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--accent)", display: "inline-block" }} />}
            </Space>
            {range && (
              <span dir="ltr" className="font-mono" style={{ fontSize: 11, color: token.colorTextTertiary }}>
                {range}
              </span>
            )}
          </Flex>
        );
      },
    },
    {
      title: t("reviewColSource"),
      dataIndex: "src",
      // dir=auto 在 div 上只是 isolate(整块一个方向);多行 cue 要逐行判定得显式 plaintext
      render: (s: string, p: ReviewPair) => {
        const range = p.startMs !== undefined && p.endMs !== undefined ? formatCueRange(p.startMs, p.endMs) : p.timing;
        return (
          <Flex vertical gap={4}>
            {isMobile && (
              <span dir="ltr" className="font-mono" style={{ fontSize: 11, color: token.colorTextTertiary }}>
                #{p.index}{range ? ` · ${range}` : ""}
              </span>
            )}
            <div dir="auto" style={{ whiteSpace: "pre-wrap", unicodeBidi: "plaintext", overflowWrap: "anywhere" }}>
              <Text type="secondary">{getTextPreview(s).displayText}</Text>
            </div>
          </Flex>
        );
      },
    },
    {
      title: t("reviewColTarget"),
      dataIndex: "trg",
      render: (_: string, p: ReviewPair) => {
        const edited = edits.has(p.index);
        const preview = getTextPreview(valueOf(p));
        return (
          <Flex align="start" gap={6}>
            <PreviewTextArea
              value={valueOf(p)}
              stats={preview}
              onEdit={(text) => setEdit(p.index, text, p.trg)}
              disabled={!p.editable}
              dir="auto"
              {...textAreaSizing(preview.displayText, 1, 4)}
              aria-label={`${t("reviewColTarget")} #${p.index}`}
              style={{ flex: 1, minWidth: 0 }}
            />
            {edited && (
              <Tooltip title={t("reviewResetRow")}>
                <Button
                  type="text"
                  size="small"
                  icon={<UndoOutlined aria-hidden />}
                  aria-label={`${t("reviewResetRow")} #${p.index}`}
                  onClick={() => setEdit(p.index, p.trg, p.trg)}
                />
              </Tooltip>
            )}
          </Flex>
        );
      },
    },
  ];

  const reviewContent = (
    <>
      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: 12 }}>
        <Input
          allowClear
          size="small"
          prefix={<SearchOutlined aria-hidden />}
          placeholder={t("reviewSearchPlaceholder")}
          aria-label={t("reviewSearchPlaceholder")}
          value={searchQuery}
          onChange={(e) => {
            setReview({ ...review, searchQuery: e.target.value, page: 1 });
          }}
          style={{ maxWidth: 300 }}
        />
        <Space size={8} wrap>
          {embedded && <Tag className="font-mono" style={{ margin: 0 }}>{pairs.length}</Tag>}
          {edits.size > 0 && (
            <Button
              size="small"
              type={showOnlyEdited ? "primary" : "default"}
              aria-pressed={showOnlyEdited}
              onClick={() => {
                setReview({ ...review, onlyEdited: !showOnlyEdited, page: 1 });
              }}>
              {t("reviewOnlyEdited", { count: edits.size })}
            </Button>
          )}
        </Space>
      </Flex>

      <Table<ReviewPair>
        size="small"
        rowKey="index"
        columns={columns}
        dataSource={visiblePairs}
        onRow={(p) => (edits.has(p.index) ? { style: { background: "var(--accent-soft)" } } : {})}
        pagination={visiblePairs.length > 30 ? { current: currentPage, pageSize: 30, size: "small", onChange: (page) => setReview({ ...review, page }) } : false}
        tableLayout="fixed"
      />
    </>
  );

  if (embedded) return reviewContent;

  return (
    <Card
      className="mt-6"
      title={
        <Space size={8} wrap>
          <span>{languageLabel ? `${t("reviewTitle")} - ${languageLabel}` : t("reviewTitle")}</span>
          <Tag className="font-mono" style={{ margin: 0 }}>{pairs.length}</Tag>
          {edits.size > 0 && (
            <Tag color="processing" style={{ margin: 0 }}>
              {t("reviewEditedCount", { count: edits.size })}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Button type="primary" size="small" icon={<DownloadOutlined aria-hidden />} onClick={handleApplyDownload} disabled={edits.size === 0}>
          {t("reviewApplyDownload")}
        </Button>
      }>
      {reviewContent}
    </Card>
  );
};

export default BilingualReviewPanel;
