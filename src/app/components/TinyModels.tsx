"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, App, Button, Collapse, Flex, Form, Input, Popconfirm, Progress, Space, Tag, Typography } from "antd";
import {
  CheckCircleOutlined,
  CloseOutlined,
  ControlOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExportOutlined,
  ImportOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useFormatter, useTranslations } from "next-intl";
import { MODEL_CHANNEL } from "@/app/lib/translation/tiny/files";
import { prepareOfflinePages } from "@/app/lib/offlinePages";
import { loadLiveResults } from "./TranslationRunProgress";
import { useFileExport } from "@/app/hooks/useFileExport";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { languages, tinyLanguage } from "@/app/lib/translation/languages-data";
import {
  clearModels, download, exportModels, importModels, loadZip, modelInventory,
  prepareWorker, removeLanguage, updateModels,
} from "@/app/lib/translation/tiny";
import styles from "./translationSettings.module.css";

type MainStatus =
  | { kind: "select" | "unavailable" | "checking" | "ready" }
  | { kind: "missing"; files: string[] }
  | { kind: "progress"; done: number; total: number };

type ManagerStatus =
  | { kind: "idle" | "checking" | "unavailable" | "importZip" | "exportZip" | "removing" }
  | { kind: "progress"; done: number; total: number };

const wrap = { maxInlineSize: "100%", whiteSpace: "normal", blockSize: "auto", minBlockSize: 24, overflowWrap: "anywhere" } as const;

const localListeners = new Set<() => void>();

function canUseTinyModels() {
  return window.isSecureContext && Boolean(window.caches && window.WebAssembly && window.DecompressionStream);
}

function subscribeModelChanges(listener: () => void) {
  localListeners.add(listener);
  const channel = window.BroadcastChannel && window.isSecureContext ? new BroadcastChannel(MODEL_CHANNEL) : null;
  if (channel) channel.onmessage = listener;
  window.addEventListener("focus", listener);
  return {
    notify: () => {
      for (const fn of localListeners) {
        if (fn !== listener) fn();
      }
      channel?.postMessage("refresh");
    },
    cleanup: () => {
      localListeners.delete(listener);
      window.removeEventListener("focus", listener);
      channel?.close();
    },
  };
}

export default function TinyModels({ pair, disabled, onReady }: {
  pair: string;
  disabled: boolean;
  onReady: (pair: string) => void;
}) {
  const t = useTranslations("translation.tiny");
  const common = useTranslations("common");
  const format = useFormatter();
  const size = (bytes: number) => format.number(bytes / 1_000_000, { style: "unit", unit: "megabyte", maximumFractionDigits: 2 });
  const [mirror] = useLocalStorage("translation-tinyMirror", "");
  const [inventory, setInventory] = useState<{ version: string; bytes: number; codes: string[]; downloadSize?: number }>();
  const [offlineReady, setOfflineReady] = useState(false);
  const { source, targets } = useMemo(() => {
    const [source, ...targets] = pair.split(",").map(code => tinyLanguage(code) ?? "");
    return { source, targets };
  }, [pair]);
  const [status, setStatus] = useState<MainStatus>({ kind: "checking" });
  const downloadSize = status.kind === "missing" ? inventory?.downloadSize : undefined;
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const notifyRef = useRef<() => void>(() => {});
  const busy = status.kind === "progress";
  const locked = disabled || busy || status.kind === "checking";

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      if (!canUseTinyModels()) {
        setStatus({ kind: "unavailable" });
        onReady("");
        return;
      }
      const valid = source && targets.length && !targets.includes("") && !targets.includes(source);
      const snapshot = await modelInventory(source, valid ? targets : []);
      const files = valid ? snapshot.files : null;
      if (!controller.signal.aborted) {
        await Promise.all([
          loadLiveResults(), loadZip(),
          import("@/app/lib/translation/services"),
          prepareWorker(controller.signal),
        ]);
      }
      if (controller.signal.aborted) return;
      setInventory(snapshot);
      setStatus(!files ? { kind: "select" } : files.length ? { kind: "missing", files } : { kind: "ready" });
      onReady(files?.length === 0 ? pair : "");
    } catch {
      if (!controller.signal.aborted) {
        setStatus({ kind: "unavailable" });
        onReady("");
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [pair, source, targets, onReady]);

  const canPrepare = Boolean(inventory);
  useEffect(() => {
    if (!canPrepare) return;
    let active = true;
    const prepare = () => {
      void prepareOfflinePages("translation").then(
        () => { if (active) setOfflineReady(true); },
        () => { if (active) setOfflineReady(false); },
      );
    };
    prepare();
    window.addEventListener("online", prepare);
    return () => {
      active = false;
      window.removeEventListener("online", prepare);
    };
  }, [canPrepare]);

  useEffect(() => {
    const check = () => void refresh();
    check();
    const { notify, cleanup } = subscribeModelChanges(check);
    notifyRef.current = notify;
    return () => {
      cleanup();
      notifyRef.current = () => {};
      request.current?.abort();
      request.current = null;
      onReady("");
    };
  }, [refresh, onReady]);

  const runDownload = async () => {
    if (locked) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    onReady("");
    setError("");
    setStatus({ kind: "progress", done: 0, total: downloadSize ?? 0 });
    try {
      await download(source, targets, controller.signal, (done, total) => setStatus({ kind: "progress", done, total }), mirror);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    }
    if (request.current !== controller) return;
    request.current = null;
    notifyRef.current();
    await refresh();
  };

  const showOfflineBadge = status.kind === "ready" && offlineReady;
  if ((status.kind === "checking" || (status.kind === "ready" && !offlineReady)) && !error) return null;

  return (
    <Flex vertical gap={6} style={{ marginBlockStart: 8, overflowWrap: "anywhere" }}>
      <Flex align="center" wrap gap="small" aria-live="polite">
        {status.kind === "progress" && (
          <>
            {status.total ? (
              <>
                <Progress percent={Math.floor(100 * status.done / status.total)} size="small" showInfo={false} style={{ width: 120, margin: 0 }} />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("progress", { done: size(status.done), total: size(status.total) })}
                </Typography.Text>
              </>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{common("pleaseWait")}</Typography.Text>
            )}
            <Button size="small" style={wrap} onClick={() => request.current?.abort()}>
              {status.total ? t("cancel") : common("cancel")}
            </Button>
          </>
        )}
        {showOfflineBadge && (
          <Tag color="success" icon={<CheckCircleOutlined aria-hidden />} style={{ margin: 0 }}>
            {t("offlineReady")}
          </Tag>
        )}
        {(status.kind === "unavailable" || status.kind === "select") && (
          <Tag color="warning" style={{ margin: 0 }}>{t(status.kind)}</Tag>
        )}
        {status.kind === "missing" && (
          <Button type="primary" size="small" icon={<DownloadOutlined aria-hidden />} style={wrap} disabled={locked} onClick={() => void runDownload()}>
            {t("download", { count: status.files.length })}{downloadSize !== undefined && " · " + size(downloadSize)}
          </Button>
        )}
      </Flex>
      {error && (
        <Typography.Text role="alert" type="danger" style={{ fontSize: 12 }}>
          {t("error")} <bdi>{error}</bdi>
        </Typography.Text>
      )}
    </Flex>
  );
}

export function TinyModelManager({ topBarLeft, serviceLabel, docsUrl, docsLabel }: {
  topBarLeft?: ReactNode;
  serviceLabel: string;
  docsUrl?: string;
  docsLabel?: string;
}) {
  const t = useTranslations("translation.tiny");
  const common = useTranslations("common");
  const language = useTranslations("languages");
  const format = useFormatter();
  const size = (bytes: number) => format.number(bytes / 1_000_000, { style: "unit", unit: "megabyte", maximumFractionDigits: 2 });
  const { message } = App.useApp();
  const save = useFileExport();
  const [mirror, setMirror] = useLocalStorage("translation-tinyMirror", "");
  const mirrorId = useId();
  const mirrorHost = mirror && URL.canParse?.(mirror) ? new URL(mirror).host : "";
  const input = useRef<HTMLInputElement>(null);
  const [inventory, setInventory] = useState<{ version: string; bytes: number; codes: string[] }>();
  const [status, setStatus] = useState<ManagerStatus>({ kind: "checking" });
  const [error, setError] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  const notifyRef = useRef<() => void>(() => {});
  const busy = status.kind === "progress" || status.kind === "importZip" || status.kind === "exportZip" || status.kind === "removing";
  const locked = busy || status.kind === "checking";

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      if (!canUseTinyModels()) {
        setStatus({ kind: "unavailable" });
        return;
      }
      const snapshot = await modelInventory("", []);
      if (controller.signal.aborted) return;
      setInventory(snapshot);
      setStatus({ kind: "idle" });
    } catch {
      if (!controller.signal.aborted) setStatus({ kind: "unavailable" });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, []);

  useEffect(() => {
    const check = () => void refresh();
    check();
    const { notify, cleanup } = subscribeModelChanges(check);
    notifyRef.current = notify;
    return () => {
      cleanup();
      notifyRef.current = () => {};
      request.current?.abort();
      request.current = null;
    };
  }, [refresh]);

  const run = async (next: ManagerStatus, action: (signal: AbortSignal) => Promise<void>) => {
    if (locked) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setStatus(next);
    try {
      await action(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    }
    if (request.current !== controller) return;
    request.current = null;
    if (next.kind !== "exportZip") notifyRef.current();
    await refresh();
  };

  const progress = (done: number, total: number) => setStatus({ kind: "progress", done, total });

  return (
    <>
      <div className={styles.detailTopBar}>
        {topBarLeft}
        {status.kind !== "unavailable" && (
          <div className={styles.detailTopActions}>
            <Button
              type="primary"
              size="small"
              icon={<SyncOutlined aria-hidden />}
              disabled={locked || !inventory}
              loading={status.kind === "progress"}
              onClick={() => run(
                { kind: "progress", done: 0, total: 0 },
                async (signal) => {
                  const changed = await updateModels(signal, progress, mirror);
                  if (!signal.aborted) message.success(t(changed ? "updated" : "upToDate"));
                },
              )}>
              {t("update")}
            </Button>
          </div>
        )}
      </div>

      <div className={styles.detailBody}>
        <div className={styles.serviceBanner}>
          <span className={styles.serviceTitle}>{serviceLabel}</span>
          {docsUrl && docsLabel && (
            <Typography.Link underline href={docsUrl} target="_blank" rel="noreferrer">
              {docsLabel}
            </Typography.Link>
          )}
        </div>

        {status.kind === "unavailable" && (
          <Alert type="warning" showIcon title={t("unavailable")} />
        )}

        {(status.kind === "progress" || status.kind === "importZip" || status.kind === "exportZip") && (
          <Flex align="center" wrap gap="small" aria-live="polite">
            {status.kind === "progress" && (
              status.total ? (
                <>
                  <Progress percent={Math.floor(100 * status.done / status.total)} size="small" showInfo={false} style={{ width: 140, margin: 0 }} />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("progress", { done: size(status.done), total: size(status.total) })}
                  </Typography.Text>
                </>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{common("pleaseWait")}</Typography.Text>
              )
            )}
            <Button size="small" style={wrap} onClick={() => request.current?.abort()}>
              {status.kind === "progress" && status.total ? t("cancel") : common("cancel")}
            </Button>
          </Flex>
        )}

        {error && (
          <Alert type="error" showIcon title={<>{t("error")} <bdi>{error}</bdi></>} />
        )}

        {status.kind !== "unavailable" && (
          <>
            <section className={styles.formSection}>
              <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: inventory?.codes.length ? 10 : 0 }}>
                <Flex align="baseline" wrap gap={8}>
                  <span className={styles.sectionTitle} style={{ marginBottom: 0 }}>{t("manage")}</span>
                  {inventory && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("usage", { size: size(inventory.bytes) })}
                      <span aria-hidden> · </span>
                      <span className="font-mono">{t("version")} <bdi>{inventory.version.slice(0, 8)}</bdi></span>
                    </Typography.Text>
                  )}
                </Flex>
                <Popconfirm title={t("confirm")} disabled={locked || !inventory?.bytes} onConfirm={() => run({ kind: "removing" }, clearModels)}>
                  <Button danger type="text" size="small" icon={<DeleteOutlined aria-hidden />} style={wrap} disabled={locked || !inventory?.bytes}>
                    {t("clear")}
                  </Button>
                </Popconfirm>
              </Flex>
              {inventory && inventory.codes.length > 0 && (
                <div className={styles.tinyLangList}>
                  {inventory.codes.map((code) => {
                    const label = languages.filter(item => tinyLanguage(item.value) === code).map(item => language(item.value)).join(" / ") || code;
                    return (
                      <span key={code} className={styles.tinyLangChip}>
                        <bdi>{label}</bdi>
                        <Popconfirm
                          title={t("removeLanguage", { language: label })}
                          disabled={locked}
                          onConfirm={() => run({ kind: "removing" }, () => removeLanguage(code))}>
                          <Button
                            danger
                            type="text"
                            size="small"
                            icon={<CloseOutlined aria-hidden />}
                            disabled={locked}
                            aria-label={common("remove") + " " + label}
                            className={styles.tinyLangRemove}
                          />
                        </Popconfirm>
                      </span>
                    );
                  })}
                </div>
              )}
            </section>

            <Collapse
              ghost
              size="small"
              className={styles.callParamsCollapse}
              activeKey={advancedOpen ? ["advanced"] : []}
              onChange={(keys) => setAdvancedOpen(Array.isArray(keys) ? keys.includes("advanced") : keys === "advanced")}
              items={[
                {
                  key: "advanced",
                  label: (
                    <div className={styles.callParamsHeader}>
                      <ControlOutlined aria-hidden />
                      <Typography.Text strong>{common("advancedSettings")}</Typography.Text>
                      {mirrorHost && (
                        <span className={styles.callParamsSummary}>
                          <bdi dir="ltr">{mirrorHost}</bdi>
                        </span>
                      )}
                    </div>
                  ),
                  children: (
                    <Flex vertical gap={12}>
                      <Space wrap size="small">
                        <input ref={input} hidden type="file" accept=".zip,application/zip" disabled={locked} onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          if (file) void run({ kind: "importZip" }, async (signal) => {
                            await importModels(file, signal);
                            if (!signal.aborted) message.success(t("imported"));
                          });
                        }} />
                        <Button
                          size="small"
                          icon={<ImportOutlined aria-hidden />}
                          style={wrap}
                          disabled={locked}
                          loading={status.kind === "importZip"}
                          onClick={() => input.current?.click()}>
                          {t("importZip")}
                        </Button>
                        <Button
                          size="small"
                          icon={<ExportOutlined aria-hidden />}
                          style={wrap}
                          disabled={locked || !inventory?.bytes}
                          loading={status.kind === "exportZip"}
                          onClick={() => run({ kind: "exportZip" }, async (signal) => {
                            const zip = await exportModels(signal, mirror);
                            signal.throwIfAborted();
                            if (inventory) await save(zip, "tinytranslate-" + inventory.version.slice(0, 8) + ".zip", "application/zip");
                          })}>
                          {t("exportZip")}
                        </Button>
                      </Space>
                      <Form layout="vertical">
                        <Form.Item label={t("mirror")} htmlFor={mirrorId} extra={t("mirrorHint")} className="!mb-0">
                          <Input
                            id={mirrorId}
                            dir="ltr"
                            type="url"
                            allowClear
                            placeholder="GitHub Raw"
                            disabled={locked}
                            value={mirror}
                            onChange={(event) => setMirror(event.target.value)}
                          />
                        </Form.Item>
                      </Form>
                    </Flex>
                  ),
                },
              ]}
            />
          </>
        )}
      </div>
    </>
  );
}
