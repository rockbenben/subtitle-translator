import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SITE_URL, pathOf, type ToolKey } from "@/app/lib/toolRegistry";
import { DEFAULT_GITHUB, SOCIAL_LINKS, feedbackHref, getGithubInfo } from "@/app/ui/navigation/config";
import { getDocUrl, isChineseLocale } from "@/app/utils";

export async function SiteFooter({ locale, standaloneTool }: { locale: string; standaloneTool?: ToolKey }) {
  const tCommon = await getTranslations({ locale, namespace: "common" });
  const tFeedback = await getTranslations({ locale, namespace: "feedback" });
  const isChinese = isChineseLocale(locale);
  const docsUrl = getDocUrl("", locale);
  const githubUrl = standaloneTool ? getGithubInfo(pathOf(standaloneTool)).url : DEFAULT_GITHUB;

  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Link href={`${standaloneTool ? SITE_URL : ""}/${locale}`} prefetch={false} className="font-display">
            ToolsByAI
          </Link>
          <span>{tCommon("footerTagline")}</span>
        </div>

        <div className="site-footer-links">
          <a href={githubUrl} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          <a href={docsUrl} target="_blank" rel="noopener noreferrer">
            {tCommon("userGuide")}
          </a>
          <Link href={feedbackHref(locale, Boolean(standaloneTool))} prefetch={false}>
            {tFeedback("feedback1")}
          </Link>
          {isChinese && (
            <a href={SOCIAL_LINKS.qq} target="_blank" rel="noopener noreferrer nofollow">
              QQ 群
            </a>
          )}
          <a href={SOCIAL_LINKS.discord} target="_blank" rel="noopener noreferrer nofollow">
            Discord
          </a>
          <a href={SOCIAL_LINKS.telegram} target="_blank" rel="noopener noreferrer nofollow">
            Telegram
          </a>
        </div>
      </div>
    </footer>
  );
}
