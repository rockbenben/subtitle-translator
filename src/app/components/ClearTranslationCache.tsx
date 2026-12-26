"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ClearOutlined } from "@ant-design/icons";
import { App, Button, ConfigProvider, Flex, Popconfirm, Typography, theme } from "antd";
import { useTranslations } from "next-intl";
import { translationCache } from "@/app/lib/storage/indexedDBStorage";

const PREFETCH_TTL_MS = 2000;
const HOVER_DELAY_MS = 150;

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

interface ClearTranslationCacheProps {
  compact?: boolean;
}

export default function ClearTranslationCache({ compact = false }: ClearTranslationCacheProps) {
  const t = useTranslations("TranslationSettings");
  const tCommon = useTranslations("common");
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const { componentDisabled } = ConfigProvider.useConfig();
  const [size, setSize] = useState<string>();
  const estimate = useRef<AbortController | null>(null);
  const fetchedAt = useRef(0);
  const hoverTimer = useRef<number | undefined>(undefined);
  const confirmOpen = useRef(false);

  const cancelEstimate = useCallback(() => {
    window.clearTimeout(hoverTimer.current);
    estimate.current?.abort();
    estimate.current = null;
  }, []);

  useEffect(() => cancelEstimate, [cancelEstimate, componentDisabled]);

  const cancelPrefetch = () => {
    if (!confirmOpen.current) cancelEstimate();
  };

  const refreshSize = () => {
    window.clearTimeout(hoverTimer.current);
    if (componentDisabled || estimate.current) return;
    if (fetchedAt.current && Date.now() - fetchedAt.current < PREFETCH_TTL_MS) return;

    const controller = new AbortController();
    estimate.current = controller;
    void translationCache.estimateBytes(controller.signal).then((bytes) => {
      if (controller.signal.aborted) return;
      estimate.current = null;
      fetchedAt.current = Date.now();
      setSize(formatSize(bytes));
    }).catch(() => {
      if (estimate.current === controller) estimate.current = null;
      if (!controller.signal.aborted) {
        fetchedAt.current = 0;
        setSize(undefined);
      }
    });
  };

  const onOpenChange = (open: boolean) => {
    confirmOpen.current = open;
    if (open) refreshSize();
    else cancelEstimate();
  };

  const resetTranslationCache = async () => {
    cancelEstimate();
    try {
      const count = await translationCache.clear();
      fetchedAt.current = 0;
      setSize(formatSize(0));
      message.success(`${t("resetCacheSuccess")} (${count})`);
    } catch (error) {
      console.error("Failed to clear cache:", error);
      message.error(t("resetCacheFail"));
    }
  };

  return (
    <Popconfirm
      disabled={componentDisabled}
      styles={{ root: { maxInlineSize: "min(360px, calc(100dvw - 32px))", overflowWrap: "break-word" } }}
      title={t("resetCacheConfirm")}
      description={
        <Flex vertical gap={4}>
          <span>{t("resetCacheConfirmDesc")}</span>
          <Typography.Text
            type="secondary"
            className="text-xs! tabular-nums"
            style={{ visibility: size ? "visible" : "hidden" }}
            aria-hidden={!size || undefined}>
            {size ? t("cacheSize", { size }) : "\u00A0"}
          </Typography.Text>
        </Flex>
      }
      onOpenChange={onOpenChange}
      onConfirm={resetTranslationCache}
      okText={t("resetCacheShort")}
      cancelText={tCommon("cancel")}
      okButtonProps={{ danger: true }}>
      <Button
        size="small"
        type={compact ? "text" : "default"}
        icon={<ClearOutlined aria-hidden />}
        onPointerEnter={() => {
          if (componentDisabled || confirmOpen.current || estimate.current) return;
          window.clearTimeout(hoverTimer.current);
          hoverTimer.current = window.setTimeout(refreshSize, HOVER_DELAY_MS);
        }}
        onPointerLeave={cancelPrefetch}
        onFocus={refreshSize}
        onBlur={cancelPrefetch}
        style={{
          maxInlineSize: "100%",
          blockSize: "auto",
          minBlockSize: 24,
          whiteSpace: "normal",
          overflowWrap: "break-word",
          textAlign: "start",
          ...(compact ? { fontSize: 12, paddingInline: 6, ...(componentDisabled ? {} : { color: token.colorTextSecondary }) } : {}),
        }}>
        {compact ? t("resetCacheShort") : t("resetCache")}
      </Button>
    </Popconfirm>
  );
}
