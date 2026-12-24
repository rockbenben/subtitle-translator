"use client";

import { useEffect, useRef, useState } from "react";
import { ClearOutlined } from "@ant-design/icons";
import { App, Button, ConfigProvider, Flex, Popconfirm, Typography, theme } from "antd";
import { useTranslations } from "next-intl";
import { translationCache } from "@/app/lib/storage/indexedDBStorage";

const PREFETCH_TTL_MS = 2000;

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

  useEffect(() => () => estimate.current?.abort(), []);

  const refreshSize = () => {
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
    if (!open) {
      estimate.current?.abort();
      estimate.current = null;
      return;
    }
    refreshSize();
  };

  const resetTranslationCache = async () => {
    estimate.current?.abort();
    estimate.current = null;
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
        onPointerEnter={refreshSize}
        onFocus={refreshSize}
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
