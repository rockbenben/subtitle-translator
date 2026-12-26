"use client";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { isTauriRuntime } from "./externalLink";

const KEY = "subtitle_translator_preferred_language";
export const setPreferredLanguage = (l: string) => {
  try {
    localStorage.setItem(KEY, l);
  } catch {}
};
const read = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const localeOf = (p: string) => p.match(/^\/([a-z]{2}(-[a-z]+)?)(?=\/|$)/i)?.[1].toLowerCase() ?? null;
export const resolveSystemLocale = (languages: readonly string[], valid: readonly string[]): string => {
  for (const language of languages) {
    const parts = language.toLowerCase().split("-");
    const locale = parts[0] === "zh" ? (parts.some((part) => ["tw", "hk", "mo", "hant"].includes(part)) ? "zh-hant" : "zh") : parts[0];
    if (valid.includes(locale)) return locale;
  }
  return "";
};
const systemLocale = (valid: string[]) => resolveSystemLocale(
  navigator.languages?.length ? navigator.languages : [navigator.language], valid,
);

// MODULE-level, not a ref: survives the [locale] layout remount a switch triggers, so
// the redirect runs exactly once per app launch and never bounces a switch (gotcha #11).
let sessionRedirectDone = false;

export interface LanguageDecision {
  /** locale to soft-redirect to, or undefined to stay put */
  redirectTo?: string;
  /** locale to write to localStorage, or undefined to leave it alone */
  persist?: string;
}

/**
 * 启动/导航时「跳哪个 locale、把哪个 locale 记成偏好」的唯一判定。抽成纯函数是
 * 为了能被 scripts/languagePreference.check.ts 直接跑 —— 这段分支出过一次真实
 * 事故（gotcha #11），而本仓库没有测试框架，不值得为它引一个。
 *
 * 【核心不变量】首次跳转那一轮【绝不写盘】：current 是窗口配置的启动入口
 * locale（/en/），不是用户偏好。写了就把偏好覆盖成 en，用户下次启动再也跳不
 * 回去。重定向后 effect 会带着新 pathname 再跑一次，那一轮才落盘。
 *
 * 【绘制前镜像】src-tauri/src/lib.rs 的 locale_boot_script 把同一份跳转判定
 * （stored 偏好 / 系统语言 / VALID 校验）提前到首帧之前执行，消掉 /en/ 英文
 * 一闪；它同样不写盘。改这里的判定要连那侧一起改，契约由
 * scripts/localeBoot.check.ts 钉。
 */
export const decideLanguage = ({
  current,
  stored,
  system,
  valid,
  redirectDone,
}: {
  current: string;
  stored: string | null;
  system: string;
  valid: string[];
  redirectDone: boolean;
}): LanguageDecision => {
  // 跳转已经发生过（或用户刚在切换器里选了语言）：当前 locale 就是偏好。
  if (redirectDone) return { persist: current };

  let pref = stored && valid.includes(stored) ? stored : null;
  let persist: string | undefined;
  if (!pref && valid.includes(system)) {
    pref = system; // 首次启动 → 跟随系统语言
    persist = system;
  }
  // 无效的历史偏好回退到实际受支持的系统语言；两者都不匹配才修复为 current。
  if (pref && valid.includes(pref) && pref !== current) return { redirectTo: pref, persist };
  return { persist: current };
};

export function useLanguagePreference(valid: string[]) {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const current = localeOf(pathname);
    if (!current) return;

    const { redirectTo, persist } = decideLanguage({
      current,
      stored: read(),
      system: systemLocale(valid),
      valid,
      redirectDone: sessionRedirectDone,
    });
    sessionRedirectDone = true;

    // 偏好写在 LanguageSelector 之外：那个文件与上游仓库 web-tools-by-ai 逐字节
    // 一致，改它等于给每次上游同步埋一个永久冲突点。导航一律经过这里，用户在
    // 切换器里的手动选择同样会被这条路径记下来。
    if (persist) setPreferredLanguage(persist);
    if (redirectTo) router.replace(pathname.replace(/^\/[a-z]{2}(-[a-z]+)?(?=\/|$)/i, `/${redirectTo}`) + window.location.search + window.location.hash); // SOFT redirect
  }, [pathname, router, valid]);
}
