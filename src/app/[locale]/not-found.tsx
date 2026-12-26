"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Result, Button } from "antd";
import Link from "next/link";

/**
 * Per-locale not-found page. Reads `useLocale()` to localize the redirect
 * + copy. Auto-redirects to the locale homepage after 5s for stranded
 * users; exposes a manual Link so AI crawlers see a discoverable URL.
 */
export default function NotFound() {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("NotFound");
  const tCommon = useTranslations("common");
  const homePath = `/${locale}`;
  const [countdown, setCountdown] = useState(5);

  useEffect(() => {
    const tick = setInterval(() => setCountdown((c) => Math.max(c - 1, 0)), 1000);
    const redirect = setTimeout(() => router.push(homePath), 5000);
    return () => {
      clearInterval(tick);
      clearTimeout(redirect);
    };
  }, [router, homePath]);

  return (
    // min-h-[60vh] 与 error.tsx 一致：min-h-screen 会在 100vh 的 Layout 里再要
    // 一屏高度，一个 404 页反而带出竖向滚动条。
    <div className="flex justify-center items-center min-h-[60vh]">
      <Result
        status="404"
        title={t("title")}
        subTitle={`${t("description")} (${countdown}s)`}
        extra={
          <Link href={homePath}>
            <Button type="primary">{tCommon("goHome")}</Button>
          </Link>
        }
      />
    </div>
  );
}
