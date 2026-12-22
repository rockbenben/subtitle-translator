"use client";

import { useMemo, useState } from "react";
import { Drawer, Table, Input, Button, Select, Space, Upload, App, Typography, Alert, Tooltip, Dropdown, Empty, Flex, Switch, Tag, Pagination } from "antd";
import { PlusOutlined, DeleteOutlined, UploadOutlined, DownloadOutlined, SearchOutlined, DownOutlined, BookOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useTranslationContext } from "@/app/components/TranslationContext";
import { languages } from "@/app/lib/translation/languages-data";
import { readTextFile } from "@/app/utils/readTextFile";
import { getErrorMessage } from "@/app/utils";
import { mergeImportedTerms, parseGlossaryTsv, type GlossaryTerm } from "@/app/lib/translation/glossary";
import { useFileExport } from "@/app/hooks/useFileExport";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import GlossaryPresetPicker from "./GlossaryPresetPicker";
import styles from "./glossaryDrawer.module.css";

const LANG_OPTIONS = languages.filter((l) => l.value !== "auto").map((l) => ({ label: `${l.name} (${l.nativelabel})`, value: l.value }));
const LANG_VALUES: ReadonlySet<string> = new Set(LANG_OPTIONS.map((l) => l.value));

// 大词表(数百条)逐行渲染 Input 会卡;按 DeepL 的管理器形态分页展示。
const PAGE_SIZE = 50;

const GlossaryDrawer = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const t = useTranslations("TranslationGlossary");
  const tCommon = useTranslations("common");
  const tTranslation = useTranslations("translation");
  const { message } = App.useApp();
  const isMobile = useIsMobile();
  const exportFile = useFileExport();
  const {
    glossaryEnabled = false,
    setGlossaryEnabled,
    glossaryPresets = [],
    activeGlossaryPreset,
    createGlossaryPreset,
    updateGlossaryPreset,
    targetLanguage,
  } = useTranslationContext();
  const [selectedLang, setSelectedLang] = useState<string>(targetLanguage || "zh");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const allTerms = useMemo(() => activeGlossaryPreset?.terms ?? [], [activeGlossaryPreset]);
  const totalCompleteCount = useMemo(
    () => allTerms.filter((term) => term.source.trim() && term.target.trim()).length,
    [allTerms],
  );

  // Turning the feature on with no glossary yet seeds a default one, so the user
  // can start adding terms immediately instead of: + -> name modal -> add.
  const handleToggle = (checked: boolean) => {
    setGlossaryEnabled?.(checked);
    if (checked && glossaryPresets.length === 0 && createGlossaryPreset) {
      createGlossaryPreset(t("defaultName"));
      message.success(t("presetCreated"));
    }
  };
  // Terms for the selected language, each carrying its index into the FULL
  // allTerms array (`__originalIdx`, matching RuleTable) so edits map back correctly.
  const visibleTerms = useMemo(() => allTerms.map((term, i) => ({ ...term, __originalIdx: i })).filter((term) => term.targetLang === selectedLang), [allTerms, selectedLang]);

  // 词表内搜索(DeepL 管理器同款):按原文/译法子串过滤,大小写不敏感。
  const searchedTerms = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return visibleTerms;
    return visibleTerms.filter((term) => term.source.toLowerCase().includes(q) || term.target.toLowerCase().includes(q));
  }, [visibleTerms, search]);

  // DeepL 规则:every entry must be unique —— 同一原文词只有一条会生效
  // (引擎按编译顺序取第一条)。大小写【敏感】:'Polish'/'polish' 是合法词对。
  const duplicateSources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const term of visibleTerms) {
      const key = term.source.trim();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([key]) => key));
  }, [visibleTerms]);

  const completeCount = useMemo(() => visibleTerms.filter((term) => term.source.trim() && term.target.trim()).length, [visibleTerms]);
  const selectedLangLabel = languages.find((l) => l.value === selectedLang)?.nativelabel ?? selectedLang;

  const totalPages = Math.max(1, Math.ceil(searchedTerms.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const mobilePageTerms = useMemo(
    () => searchedTerms.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [searchedTerms, currentPage],
  );

  // 返回是否真的落盘:活动预设可能在抽屉开着时被另一标签页删掉
  // (useLocalStorage 跨标签同步)—— 调用方(importTsv)据此分流提示,
  // 不能在没保存任何东西时报"导入成功"。判【对象】而非 id:删除后 id
  // 可悬空残留(usePresetCollection.update 对不存在的 id 静默 no-op),
  // 只判 id 会在没写入任何东西时返回 true。
  const saveTerms = (next: GlossaryTerm[]): boolean => {
    if (!activeGlossaryPreset) return false;
    updateGlossaryPreset(activeGlossaryPreset.id, { terms: next });
    return true;
  };
  const editTerm = (originalIdx: number, patch: Partial<GlossaryTerm>) => saveTerms(allTerms.map((term, i) => (i === originalIdx ? { ...term, ...patch } : term)));
  const removeTerm = (originalIdx: number) => saveTerms(allTerms.filter((_, i) => i !== originalIdx));
  // 新词条置顶(DeepL 同款),并清掉搜索词 —— 空行会被当前搜索过滤掉,
  // 用户会以为"添加没反应"。
  const addTerm = () => {
    setSearch("");
    setPage(1);
    saveTerms([{ source: "", target: "", targetLang: selectedLang }, ...allTerms]);
  };

  // Tabs/newlines are the TSV field/record separators — collapse them to a space
  // so a value that contains one can't corrupt the export or the round-trip.
  const cleanCell = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

  const exportTsv = () => {
    // 主按钮在「全语言有词、当前语言为空」时也可点(disabled 只看 allTerms)——
    // 给提示而不是下载空文件。
    if (visibleTerms.length === 0) {
      message.info(t("noTermsForLang"));
      return;
    }
    const tsv = visibleTerms.map((term) => `${cleanCell(term.source)}\t${cleanCell(term.target)}`).join("\n");
    void exportFile(tsv, `glossary-${selectedLang}.tsv`, "text/tab-separated-values");
  };
  // 3 列变体(source⇥target⇥targetLang):整个预设一个文件,跨设备/分享用。
  // 借鉴 DeepL 的多语言对上传格式 —— 我们只绑目标语言,三列即可。
  const exportAllTsv = () => {
    const tsv = allTerms.map((term) => `${cleanCell(term.source)}\t${cleanCell(term.target)}\t${term.targetLang}`).join("\n");
    void exportFile(tsv, "glossary-all.tsv", "text/tab-separated-values");
  };

  // 固定 TSV 单一格式:制表符在术语文本里几乎不会出现,无需 CSV 的引号/
  // 转义规则,且与电子表格的剪贴板格式(粘贴即 TSV)天然互通。解析/合并
  // 语义(可选第 3 列语言码、merge-don't-wipe、大小写敏感 overlay)在
  // glossary.ts 的纯函数里,带单测。
  const importTsv = (file: File) => {
    // readTextFile(decodeFileBytes)而非 readAsText:readAsText 只按 UTF-8 解,中文
    // Windows 上 Excel 导出的 ANSI/GBK TSV 会被解成 U+FFFD 乱码,parse 后仍通过
    // source/target 非空过滤 —— 损坏的词条被【静默持久化】还报导入成功,翻译时术语永远匹配不上。
    readTextFile(file)
      .then((text) => {
        const parsed = parseGlossaryTsv(text, selectedLang, LANG_VALUES);
        if (saveTerms(mergeImportedTerms(allTerms, parsed))) {
          message.success(t("importDone", { count: parsed.length }));
        } else {
          // 活动预设已不存在(被另一标签页删除)——什么都没保存,不能报成功
          message.error(t("presetEmptyHint"));
        }
      })
      .catch((error: unknown) => {
        console.error("Glossary import failed:", error);
        // 【带上原始消息】,同 useFileUpload 的理由:decodeFileBytes 判不出编码时
        // 抛的是一句可操作的指引("re-save the file as UTF-8"),裸 fileReadFailed
        // 把它整个吞掉。这里比翻译工具更需要它 —— 中文 Windows 上 Excel 导出的
        // GBK TSV 正是这个功能存在的场景,而本抽屉连编码回退都没有。
        message.error(`${tCommon("fileReadFailed")}: ${getErrorMessage(error)}`);
      });
    return false;
  };

  const columns = [
    {
      title: t("colSource"),
      dataIndex: "source",
      render: (_: string, term: (typeof visibleTerms)[number]) => (
        <Input
          value={term.source}
          dir="auto"
          placeholder={t("sourcePlaceholder")}
          aria-label={t("sourcePlaceholder")}
          status={duplicateSources.has(term.source.trim()) ? "warning" : undefined}
          onChange={(e) => editTerm(term.__originalIdx, { source: e.target.value })}
        />
      ),
    },
    {
      // DeepL 的列头直接用语言名 —— 多语言词表里"译法"列属于哪门语言一眼可辨。
      title: `${t("colTarget")} · ${selectedLangLabel}`,
      dataIndex: "target",
      render: (_: string, term: (typeof visibleTerms)[number]) => (
        <Input
          value={term.target}
          dir="auto"
          placeholder={t("targetPlaceholder")}
          aria-label={t("targetPlaceholder")}
          // 半成品行(有原文无译法)引擎会跳过 —— 标出来,免得用户疑惑词条不生效。
          status={term.source.trim() && !term.target.trim() ? "warning" : undefined}
          onChange={(e) => editTerm(term.__originalIdx, { target: e.target.value })}
        />
      ),
    },
    { title: "", width: 48, render: (_: unknown, term: (typeof visibleTerms)[number]) => <Button danger type="text" icon={<DeleteOutlined />} aria-label={tCommon("remove")} onClick={() => removeTerm(term.__originalIdx)} /> },
  ];

  const hintTooltipContent = (
    <span>
      {t("exampleHint")}
      <br />
      {t("langHint")}
    </span>
  );

  return (
    <Drawer
      size={isMobile ? "100vw" : "min(640px, 92vw)"}
      open={open}
      onClose={onClose}
      styles={{
        header: isMobile ? { padding: "12px 16px" } : undefined,
        body: { padding: isMobile ? 12 : 20 },
      }}
      title={
        <Space size="small" wrap>
          <BookOutlined aria-hidden />
          <span>{t("title")}</span>
          {activeGlossaryPreset && (
            <Tag color={glossaryEnabled ? "success" : "default"} style={{ margin: 0 }}>
              {t("termCount", { count: totalCompleteCount })}
            </Tag>
          )}
        </Space>
      }
      extra={
        isMobile ? (
          <Tooltip title={t("enable")}>
            <Switch size="small" checked={glossaryEnabled} onChange={handleToggle} aria-label={t("enable")} />
          </Tooltip>
        ) : (
          <Flex component="label" align="center" gap={8} className="cursor-pointer">
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>
              {t("enable")}
            </Typography.Text>
            <Switch size="small" checked={glossaryEnabled} onChange={handleToggle} aria-label={t("enable")} />
          </Flex>
        )
      }>
      <div className={styles.container}>
        <div className={styles.presetCard}>
          <p className={styles.subtitle}>{t("subtitle")}</p>
          <GlossaryPresetPicker />
        </div>

        {!activeGlossaryPreset ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={glossaryPresets.length === 0 ? t("presetEmptyHint") : t("presetSelect")}>
            {glossaryPresets.length === 0 &&
              (!glossaryEnabled ? (
                <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => handleToggle(true)}>
                  {t("enable")}
                </Button>
              ) : (
                <Button
                  type="primary"
                  icon={<PlusOutlined aria-hidden />}
                  onClick={() => {
                    createGlossaryPreset?.(t("defaultName"));
                    message.success(t("presetCreated"));
                  }}>
                  {t("presetNew")}
                </Button>
              ))}
          </Empty>
        ) : (
          <>
            <div className={styles.toolbar}>
              <div className={styles.toolbarRow}>
                <div className={styles.langGroup}>
                  <span id="glossary-lang-label" className={styles.langLabel}>
                    {tTranslation("targetLanguage")}
                  </span>
                  <Select
                    aria-labelledby="glossary-lang-label"
                    className={styles.langSelect}
                    showSearch={{ optionFilterProp: "label" }}
                    value={selectedLang}
                    onChange={(val) => {
                      setSelectedLang(val);
                      setPage(1);
                    }}
                    options={LANG_OPTIONS}
                  />
                </div>
                <div className={styles.tsvActions}>
                  <Tooltip title={t("tsvHint")}>
                    <Upload accept=".tsv,.txt" showUploadList={false} beforeUpload={importTsv}>
                      <Button icon={<UploadOutlined aria-hidden />}>{t("importTsv")}</Button>
                    </Upload>
                  </Tooltip>
                  {/* Split button: click = current language (2-col, DeepL-TSV compatible);
                      menu = all languages (3-col with targetLang). */}
                  <Space.Compact>
                    <Button icon={<DownloadOutlined aria-hidden />} onClick={exportTsv} disabled={allTerms.length === 0}>
                      {t("exportTsv")}
                    </Button>
                    <Dropdown
                      menu={{
                        items: [{ key: "all", label: t("exportAllTsv") }],
                        onClick: ({ key }) => {
                          if (key === "all") exportAllTsv();
                        },
                      }}
                      disabled={allTerms.length === 0}>
                      {/* The split button's toggle half has no text of its own, so without a
                          label its only accessible name was antd's English glyph name ("down"). */}
                      <Button icon={<DownOutlined aria-hidden />} aria-label={tTranslation("exportOptions")} />
                    </Dropdown>
                  </Space.Compact>
                </div>
              </div>

              <div className={styles.searchRow}>
                <Input
                  allowClear
                  dir="auto"
                  prefix={<SearchOutlined aria-hidden />}
                  className={styles.searchInput}
                  placeholder={t("searchPlaceholder")}
                  aria-label={t("searchPlaceholder")}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
                <span className={styles.countText}>{t("termCount", { count: completeCount })}</span>
                {visibleTerms.length > 0 && (
                  <Tooltip title={hintTooltipContent}>
                    <QuestionCircleOutlined aria-hidden className={styles.helpIcon} />
                  </Tooltip>
                )}
              </div>
            </div>

            {visibleTerms.length === 0 && (
              <p className={styles.inlineHint}>
                {t("exampleHint")}
                <br />
                {t("langHint")}
              </p>
            )}

            {duplicateSources.size > 0 && <Alert type="warning" showIcon title={t("duplicateHint")} />}

            <Button block type="dashed" icon={<PlusOutlined aria-hidden />} onClick={addTerm}>
              {t("addTerm")}
            </Button>

            {isMobile ? (
              searchedTerms.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("noTermsForLang")} />
              ) : (
                <>
                  <div className={styles.mobileTermList}>
                    {mobilePageTerms.map((term) => (
                      <div key={term.__originalIdx} className={styles.mobileTermCard}>
                        <div className={styles.mobileTermHeader}>
                          <span className={styles.mobileTermLabel}>{t("colSource")}</span>
                          <Button
                            danger
                            type="text"
                            size="small"
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={tCommon("remove")}
                            onClick={() => removeTerm(term.__originalIdx)}
                          />
                        </div>
                        <Input
                          value={term.source}
                          dir="auto"
                          placeholder={t("sourcePlaceholder")}
                          aria-label={t("sourcePlaceholder")}
                          status={duplicateSources.has(term.source.trim()) ? "warning" : undefined}
                          onChange={(e) => editTerm(term.__originalIdx, { source: e.target.value })}
                        />
                        <span className={styles.mobileTermLabel}>{`${t("colTarget")} · ${selectedLangLabel}`}</span>
                        <Input
                          value={term.target}
                          dir="auto"
                          placeholder={t("targetPlaceholder")}
                          aria-label={t("targetPlaceholder")}
                          status={term.source.trim() && !term.target.trim() ? "warning" : undefined}
                          onChange={(e) => editTerm(term.__originalIdx, { target: e.target.value })}
                        />
                      </div>
                    ))}
                  </div>
                  {searchedTerms.length > PAGE_SIZE && (
                    <div className={styles.mobilePagination}>
                      <Pagination
                        simple
                        current={currentPage}
                        pageSize={PAGE_SIZE}
                        total={searchedTerms.length}
                        onChange={setPage}
                      />
                    </div>
                  )}
                </>
              )
            ) : (
              <Table
                size="small"
                tableLayout="fixed"
                rowKey="__originalIdx"
                columns={columns}
                dataSource={searchedTerms}
                pagination={searchedTerms.length > PAGE_SIZE ? { pageSize: PAGE_SIZE, showSizeChanger: false } : false}
                locale={{ emptyText: t("noTermsForLang") }}
              />
            )}
          </>
        )}
      </div>
    </Drawer>
  );
};

export default GlossaryDrawer;
