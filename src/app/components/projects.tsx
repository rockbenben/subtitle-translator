"use client";

import {
  BgColorsOutlined,
  DatabaseOutlined,
  PartitionOutlined,
  ExperimentOutlined,
  ScissorOutlined,
  FileTextOutlined,
  ReadOutlined,
  CodeOutlined,
  GlobalOutlined,
  BookOutlined,
  FileSearchOutlined,
  EditOutlined,
  SwapOutlined,
  FileSyncOutlined,
  NodeIndexOutlined,
  VideoCameraOutlined,
  FileMarkdownOutlined,
  TranslationOutlined,
  LinkOutlined,
  UnorderedListOutlined,
  RetweetOutlined,
  SyncOutlined,
  TableOutlined,
  OrderedListOutlined,
  ToolOutlined,
  MessageOutlined,
  DiffOutlined,
  MergeCellsOutlined,
  AppstoreOutlined,
  FilePdfOutlined,
} from "@ant-design/icons";
import { useTranslations, useLocale } from "next-intl";
import { isChineseLocale } from "@/app/utils";
import { SITE_URL, TOOL_GROUPS, TOOL_KEYS, TOOL_REGISTRY, pathOf, toolPathsByGroup, type ToolGroup, type ToolKey } from "@/app/lib/toolRegistry";
import { feedbackHref } from "@/app/ui/navigation/config";

export interface Project {
  /** Camel-case tool key — matches TOOL_REGISTRY entry */
  toolKey: ToolKey;
  /** URL slug (path segment after /{locale}/) */
  key: string;
  /** i18n key under tools.<toolKey>.title */
  titleKey: string;
  /** i18n key under tools.<toolKey>.description */
  descriptionKey: string;
  icon: React.ReactNode;
}

interface ExternalTool {
  key: string;
  icon: React.ReactNode;
  chineseOnly?: boolean;
  title?: string;
  titleKey?: string;
}

const externalTools: ExternalTool[] = [
  { key: "aishort", title: "AI Short", icon: <ExperimentOutlined /> },
  { key: "legendtalk", titleKey: "navigation.externalTools.legendtalk", icon: <MessageOutlined /> },
  { key: "imgprompt", titleKey: "navigation.externalTools.imgprompt", icon: <BgColorsOutlined /> },
  { key: "reflowpdf", title: "ReflowPDF", icon: <FilePdfOutlined /> },
  { key: "learndata", titleKey: "navigation.externalTools.learndata", icon: <BookOutlined />, chineseOnly: true },
  { key: "hub365", titleKey: "navigation.externalTools.hub365", icon: <AppstoreOutlined /> },
];

const getExternalHref = (key: string, locale: string, isChinese: boolean): string => {
  switch (key) {
    case "aishort":
      if (locale === "zh") return "https://www.aishort.top/";
      if (locale === "zh-hant") return "https://www.aishort.top/zh-Hant";
      if (locale === "id") return "https://www.aishort.top/ind";
      return `https://www.aishort.top/${locale}`;
    case "imgprompt":
      return `https://prompt.newzone.top/${locale}`;
    case "reflowpdf":
      return `https://pdf.newzone.top/${locale}/`;
    case "legendtalk":
      return `https://talk.newzone.top/${locale}`;
    case "learndata":
      return "https://newzone.top/";
    case "hub365":
      return `https://365.aishort.top/?lang=${isChinese ? "zh" : "en"}`;
    default:
      return "#";
  }
};

const projectCategories = {
  translate: toolPathsByGroup("translate"),
  textParser: toolPathsByGroup("textParser"),
  jsonParser: toolPathsByGroup("jsonParser"),
  dataParser: toolPathsByGroup("dataParser"),
} as const;

const TOOL_ICONS: Record<ToolKey, React.ReactNode> = {
  subtitleTranslator: <VideoCameraOutlined />,
  mdTranslator: <FileMarkdownOutlined />,
  jsonTranslate: <TranslationOutlined />,
  textSplitter: <ScissorOutlined />,
  chineseConversion: <RetweetOutlined />,
  novelProcessor: <ReadOutlined />,
  textToolbox: <CodeOutlined />,
  textDiff: <DiffOutlined />,
  dataBatch: <TableOutlined />,
  textJoiner: <MergeCellsOutlined />,
  braceExpander: <PartitionOutlined />,
  jsonValueExtractor: <FileSearchOutlined />,
  jsonNodeEdit: <EditOutlined />,
  jsonValueTransformer: <FileSyncOutlined />,
  jsonValueSwapper: <SwapOutlined />,
  jsonNodeInserter: <NodeIndexOutlined />,
  jsonSortClassify: <OrderedListOutlined />,
  jsonMatchUpdate: <SyncOutlined />,
  dataParserFlare: <LinkOutlined />,
  dataParserImgPrompt: <UnorderedListOutlined />,
};

const GROUP_ICONS: Record<ToolGroup | "otherTools", React.ReactNode> = {
  translate: <GlobalOutlined aria-hidden />,
  textParser: <FileTextOutlined aria-hidden />,
  jsonParser: <DatabaseOutlined aria-hidden />,
  dataParser: <FileSearchOutlined aria-hidden />,
  otherTools: <ToolOutlined aria-hidden />,
};

/** 核心翻译套件展示的格式微标签 */
export const TOOL_TAGS: Partial<Record<ToolKey, readonly string[]>> = {
  subtitleTranslator: ["SRT", "ASS", "VTT", "LRC"],
  mdTranslator: ["Markdown", "MDX", "Code"],
  jsonTranslate: ["i18n", "JSONPath", "Batch"],
};

/** 跨语种格式/用途检索词，供首页过滤与 ⌘K 命令面板命中文件后缀与常见别名 */
export const TOOL_KEYWORDS = {
  subtitleTranslator: ["srt", "ass", "ssa", "vtt", "sbv", "lrc", "subtitle", "video", "bilingual"],
  mdTranslator: ["markdown", "md", "mdx", "docs", "hugo", "docusaurus", "frontmatter"],
  jsonTranslate: ["json", "i18n", "locale", "jsonpath", "yaml", "translate"],
  textSplitter: ["split", "chunk", "prompt", "ai", "token", "slice"],
  textJoiner: ["join", "merge", "csv", "sql", "json", "template", "columns"],
  braceExpander: ["brace", "bash", "expand", "range", "generate", "batch"],
  textDiff: ["diff", "compare", "csv", "ini", "patch", "side-by-side"],
  chineseConversion: ["opencc", "simplified", "traditional", "tw", "hk", "kanji", "zh"],
  novelProcessor: ["novel", "txt", "ebook", "gbk", "chapter", "typeset", "shuzhai"],
  textToolbox: ["regex", "regexp", "sort", "dedupe", "unique", "filter", "replace", "trim", "case"],
  dataBatch: ["excel", "xlsx", "csv", "dedupe", "column", "batch", "table"],
  jsonValueExtractor: ["json", "jsonpath", "extract", "field", "pick"],
  jsonNodeEdit: ["json", "node", "edit", "prefix", "suffix", "replace"],
  jsonValueTransformer: ["json", "map", "transform", "migrate", "jsonpath"],
  jsonValueSwapper: ["json", "swap", "exchange", "fields"],
  jsonNodeInserter: ["json", "insert", "add", "node"],
  jsonSortClassify: ["json", "sort", "group", "classify", "order"],
  jsonMatchUpdate: ["json", "match", "update", "merge", "lookup"],
  dataParserFlare: ["flare", "yaml", "bookmark", "bookmarks", "html"],
  dataParserImgPrompt: ["imgprompt", "prompt", "midjourney", "stable diffusion", "json"],
} as const satisfies Record<ToolKey, readonly string[]>;

export const projects: Project[] = TOOL_KEYS.map((toolKey) => ({
  toolKey,
  key: TOOL_REGISTRY[toolKey].path,
  titleKey: `tools.${toolKey}.title`,
  descriptionKey: `tools.${toolKey}.description`,
  icon: TOOL_ICONS[toolKey],
}));

const projectsMap = projects.reduce((acc: Record<string, Project>, project) => {
  acc[project.key] = project;
  return acc;
}, {});

export interface NavGroupItem {
  key: string;
  href: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  external?: boolean;
}

export interface NavGroup {
  key: ToolGroup | "otherTools";
  label: string;
  icon: React.ReactNode;
  items: NavGroupItem[];
}

export function toolHref(locale: string, toolKey: ToolKey, standaloneTool?: ToolKey): string {
  const home = `/${locale}`;
  if (toolKey === standaloneTool) return home;
  return `${standaloneTool ? SITE_URL : ""}${home}/${pathOf(toolKey)}`;
}

export const useNavGroups = (standaloneTool?: ToolKey): NavGroup[] => {
  const t = useTranslations();
  const locale = useLocale();
  const isChinese = isChineseLocale(locale);

  const buildToolItems = (keys: readonly string[]): NavGroupItem[] =>
    keys
      .map((slug) => projectsMap[slug])
      .filter((p): p is Project => p !== undefined && p.toolKey !== standaloneTool)
      .map((p) => ({
        key: p.key,
        href: toolHref(locale, p.toolKey, standaloneTool),
        title: t(p.titleKey),
        description: t(p.descriptionKey),
        icon: p.icon,
      }));

  const otherItems: NavGroupItem[] = [
    ...externalTools
      .filter((tool) => !tool.chineseOnly || isChinese)
      .map((tool) => ({
        key: tool.key,
        href: getExternalHref(tool.key, locale, isChinese),
        title: tool.titleKey ? t(tool.titleKey) : (tool.title ?? tool.key),
        description: "",
        icon: tool.icon,
        external: true,
      })),
    {
      key: "feedback",
      href: feedbackHref(locale, Boolean(standaloneTool)),
      title: t("feedback.feedback1"),
      description: "",
      icon: <MessageOutlined />,
      external: false,
    },
  ];

  return [
    ...TOOL_GROUPS.map((group) => ({
      key: group,
      label: t(`navigation.${group}`),
      icon: GROUP_ICONS[group],
      items: buildToolItems(projectCategories[group]),
    })).filter((group) => group.items.length > 0),
    {
      key: "otherTools",
      label: t("navigation.otherTools"),
      icon: GROUP_ICONS.otherTools,
      items: otherItems,
    },
  ];
};
