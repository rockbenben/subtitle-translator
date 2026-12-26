"use client";
import { useEffect, useRef, useCallback } from "react";
import { useLocale } from "next-intl";
import { App, Button, Flex } from "antd";
import { checkForUpdates, PendingUpdate } from "./updater";
import { getUpdaterStrings } from "./updaterI18n";
import { isTauri } from "./externalLink";

const SKIPPED_KEY = "subtitle_translator_skipped_version";
const TOAST_KEY = "updater-install";

export const useAutoUpdate = ({ startupDelay = 3000, checkInterval = 24 * 60 * 60 * 1000 } = {}) => {
  const { modal, message } = App.useApp();
  const locale = useLocale();
  const checkedStartup = useRef(false);
  const lastCheck = useRef(0);

  const confirm = useCallback(
    (update: PendingUpdate) => {
      const t = getUpdaterStrings(locale);
      const skipVersion = () => {
        try {
          localStorage.setItem(SKIPPED_KEY, update.version);
        } catch {}
      };
      const instance = modal.confirm({
        title: t.title,
        content: t.content(update.version),
        cancelText: t.remindLater,
        okText: t.installNow,
        focusable: { autoFocusButton: "cancel" },
        afterClose: () => { void update.close(); },
        footer: (_, { CancelBtn, OkBtn }) => (
          <Flex gap={8} justify="flex-end" wrap>
            <CancelBtn />
            <Button
              type="text"
              onClick={() => {
                skipVersion();
                instance.destroy();
              }}
            >
              {t.skipVersion}
            </Button>
            <OkBtn />
          </Flex>
        ),
        // 下载发生在用户确认之后(检查阶段不再偷跑),随后 install() 正常会直接
        // 重启应用。包一层是给 portable exe(gotcha #8)等安装形态的失败留反馈。
        onOk: async () => {
          try {
            message.loading({ content: t.downloading(0, null), key: TOAST_KEY, duration: 0 });
            await update.downloadAndInstall((downloaded, total) => {
              message.loading({ content: t.downloading(downloaded, total), key: TOAST_KEY, duration: 0 });
            });
            // install() 成功会重启,正常走不到这;没重启(安装布局不支持)时关掉
            // 「安装中」提示,别挂一条永远转圈的消息。
            message.destroy(TOAST_KEY);
          } catch (e) {
            console.error("Update install failed:", e);
            message.destroy(TOAST_KEY);
            message.error(t.failed);
          }
        },
      });
    },
    [modal, message, locale],
  );

  const run = useCallback(async () => {
    if (!(await isTauri())) return;
    const now = Date.now();
    if (now - lastCheck.current < 60 * 60 * 1000) return; // throttle 1h
    lastCheck.current = now;
    // 只做检查;安装包等用户在弹窗里确认后才开始下载
    const r = await checkForUpdates();
    if (r.hasUpdate && r.update?.version) {
      let skipped = "";
      try {
        skipped = localStorage.getItem(SKIPPED_KEY) || "";
      } catch {}
      if (skipped === r.update.version) { await r.update.close(); return; }
      confirm(r.update);
    }
  }, [confirm]);

  useEffect(() => {
    if (checkedStartup.current) return;
    const t = setTimeout(() => {
      checkedStartup.current = true;
      run();
    }, startupDelay);
    return () => clearTimeout(t);
  }, [run, startupDelay]);

  useEffect(() => {
    const id = setInterval(run, checkInterval);
    return () => clearInterval(id);
  }, [run, checkInterval]);
};
