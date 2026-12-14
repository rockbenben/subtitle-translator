/**
 * Navigation Configuration Constants
 * 导航栏配置常量 - 通用配置，可同步到子项目
 */
import { SITE_URL } from "@/app/lib/toolRegistry";

export function feedbackHref(locale: string, standalone: boolean): string {
  return `${standalone ? SITE_URL : ""}/${locale}/feedback`;
}

// ============ 社交链接配置 ============

/**
 * 社交链接配置
 * Social links configuration
 */
export const SOCIAL_LINKS = {
  discord: "https://discord.gg/PZTQfJ4GjX",
  telegram: "https://t.me/aishort_top",
  qq: "https://qm.qq.com/q/xBIoofc52w",
} as const;

// ============ GitHub 仓库映射 ============

/**
 * 路径到公开 GitHub 仓库映射
 * Path to public GitHub repository mapping
 */
export const PATH_TO_GITHUB_MAP: Record<string, string> = {
  "subtitle-translator": "https://github.com/rockbenben/subtitle-translator",
  "json-translate": "https://github.com/rockbenben/json-translate",
  "md-translator": "https://github.com/rockbenben/md-translator",
  "text-splitter": "https://github.com/rockbenben/text-splitter",
  "text-joiner": "https://github.com/rockbenben/text-joiner",
  "brace-expander": "https://github.com/rockbenben/brace-expander",
  "text-diff": "https://github.com/rockbenben/text-diff",
  "chinese-conversion": "https://github.com/rockbenben/chinese-conversion",
  "novel-processor": "https://github.com/rockbenben/novel-processor",
};

export const DEFAULT_GITHUB = "https://github.com/rockbenben/docs-tools-by-ai";

export const getGithubInfo = (pathname: string): { url: string; repoName: string | null } => {
  const match = Object.entries(PATH_TO_GITHUB_MAP).find(([key]) => pathname.includes(key));
  if (!match) return { url: DEFAULT_GITHUB, repoName: null };
  return { url: match[1], repoName: match[0] };
};
