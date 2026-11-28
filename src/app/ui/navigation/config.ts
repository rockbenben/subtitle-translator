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
