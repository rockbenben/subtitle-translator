"use client";

import { App } from "antd";
import { useTranslations } from "next-intl";

import { shouldExportInWorker } from "@/app/lib/largeTextPolicy";
import { runOutput } from "@/app/lib/output";

type CopySource = string | { texts: string[]; separator: string };

export const useCopyToClipboard = () => {
  const t = useTranslations("CopyToClipboard");
  const { message: appMessage } = App.useApp();

  // Shared key so back-to-back copies replace the previous toast instead of
  // stacking — copy is the highest-frequency toast in the app.
  const KEY = "clipboard";

  const copyToClipboard = async (source: CopySource, targetText?: string) => {
    const { texts, separator } = typeof source === "string" ? { texts: [source], separator: "" } : source;
    const length = texts.reduce((n, text) => n + text.length, Math.max(0, texts.length - 1) * separator.length);
    const large = shouldExportInWorker(length, texts.length);
    const joined = () => typeof source === "string" ? source : texts.join(separator);
    if (!(texts.length > 1 && /\S/.test(separator)) && !texts.some(text => /\S/.test(text))) {
      const warningMsg = targetText ? `${targetText}${t("empty")}` : t("empty");
      appMessage.warning({ content: warningMsg, key: KEY });
      return;
    }

    // Clipboard API 只在安全上下文可用 —— 内网 http:// 自部署下 navigator.clipboard
    // 直接是 undefined。此前这里只报「不支持」,复制按钮在整个内网部署里全废;
    // 退回 execCommand("copy")(已废弃但所有目标浏览器仍实现)保住这条路。
    const copyViaExecCommand = (value: string) => {
      const ta = document.createElement("textarea");
      // Select a sentinel only. Laying out the entire document can freeze the page.
      let copied = false;
      const onCopy = (event: ClipboardEvent) => {
        if (!event.clipboardData) return;
        event.clipboardData.setData("text/plain", value);
        event.preventDefault();
        copied = true;
      };
      ta.value = large ? " " : value;
      // 不能用 display:none —— 选区要求元素可渲染
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      try {
        if (large) document.addEventListener("copy", onCopy, true);
        return document.execCommand("copy") && (!large || copied);
      } finally {
        document.removeEventListener("copy", onCopy, true);
        document.body.removeChild(ta);
      }
    };

    try {
      const clipboard = navigator.clipboard;
      if (large && clipboard?.write && typeof ClipboardItem !== "undefined" && typeof Worker !== "undefined") {
        // Start write in the click handler, while transient activation still applies.
        const type = "text/plain";
        const data = runOutput({ name: "encode", texts, separator, type });
        await clipboard.write([new ClipboardItem({ [type]: data })]);
      } else if (clipboard?.writeText) {
        await clipboard.writeText(joined());
      } else if (!copyViaExecCommand(joined())) {
        appMessage.error({ content: t("unsupported"), key: KEY });
        return;
      }
      const successMsg = targetText ? `${targetText}${t("success")}` : t("success");
      appMessage.success({ content: successMsg, key: KEY });
    } catch (err) {
      console.error("Copy to clipboard failed: ", err);
      const errorMsg = targetText ? `${targetText}${t("failure")}` : t("failure");
      appMessage.error({ content: errorMsg, key: KEY });
    }
  };

  return { copyToClipboard };
};
