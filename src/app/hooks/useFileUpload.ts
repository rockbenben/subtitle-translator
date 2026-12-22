"use client";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { App } from "antd";
import { useTranslations } from "next-intl";
import { readTextFile } from "@/app/utils/readTextFile";
import { getErrorMessage } from "@/app/utils";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import type { UploadFile, UploadProps } from "antd";

type UploadItem = UploadFile & { localFile?: File; encoding?: string };

// toolKey = 调用方的工具 slug,只用来给 singleFileMode 分键(同 useExportFilename)。
const useFileUpload = (toolKey?: string) => {
  const { message } = App.useApp();
  const t = useTranslations("common");
  const [sourceText, setSourceText] = useState<string>("");
  const [fileList, setFileList] = useState<UploadItem[]>([]);
  // antd 会在同一批次内为每个文件派发 onChange。回调读最近写入的列表，不依赖 React 渲染时机。
  const latestItems = useRef<UploadItem[]>([]);
  const localUid = useRef(0);
  const [keepBatch, setKeepBatch] = useState(false);
  const uploadMode = fileList.length > 1 || keepBatch ? "multiple" : "single";
  const multipleFiles = useMemo(() => fileList.flatMap(({ localFile }) => localFile ? [localFile] : []), [fileList]);
  const [singleFileMode, setSingleFileMode] = useLocalStorage<boolean>(`${toolKey ?? "upload"}-singleFileMode`, false);
  const [pendingReads, setPendingReads] = useState(0);

  const readers = useRef(new Set<AbortController>());
  useEffect(() => {
    const active = readers.current;
    return () => active.forEach((reader) => reader.abort());
  }, []);

  // Superseding one editor read must never cancel an independent batch callback.
  const sourceReader = useRef<AbortController | null>(null);
  const cancelSource = useCallback(() => {
    sourceReader.current?.abort();
    sourceReader.current = null;
  }, []);

  // onError lets batch callers settle their per-file Promise when decode/read fails.
  // Without it the success `callback` (which usually calls resolve()) never runs, so a
  // single bad file hangs the whole batch loop forever.
  const readFile = (file: File, callback: (text: string) => void, onError?: () => void, encoding?: string, source = false) => {
    const reader = new AbortController();
    if (source) {
      cancelSource();
      sourceReader.current = reader;
    }
    readers.current.add(reader);
    setPendingReads((count) => count + 1);
    // 编码自适应解码(UTF-8 fatal 试解 → jschardet 检测)在共享的 readTextFile /
    // decodeFileBytes 里 —— 词汇表/保护规则导入同此管线,策略说明见 encoding.ts。
    readTextFile(file, { encoding, normalize: true, signal: reader.signal })
      .then((text) => {
        reader.signal.throwIfAborted();
        callback(text);
      })
      .catch((error: unknown) => {
        if (reader.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          onError?.();
          return;
        }
        console.error("处理文件出错：", error);
        // 【带上原始消息】。decodeFileBytes 在判不出编码时抛的是一句可操作的
        // 指引("unrecognized text encoding — re-save the file as UTF-8"),
        // 而通用的 fileProcessFailed 把它整个吞掉:中文 Windows 上 Excel/记事本
        // 存出的短 GBK 字幕会被 jschardet 误判成 IBM855 之类(实测),用户只看到
        // 「文件处理失败」,而三个翻译工具都没有手动选编码的入口 —— 等于无路可走。
        // getErrorMessage 而非手写 instanceof:后者对【非 Error 抛出】(字符串、
        // 对象)返回空串,又退回成裸的「文件处理失败」—— 正是这段改动要消除的。
        message.warning(`${t("fileProcessFailed")}: ${getErrorMessage(error)}`);
        onError?.();
      })
      .finally(() => {
        readers.current.delete(reader);
        if (sourceReader.current === reader) sourceReader.current = null;
        setPendingReads((count) => count - 1);
      });
  };

  const publishItems = useCallback((next: UploadItem[]) => {
    if (next.length !== 1) setKeepBatch(false);
    latestItems.current = next;
    setFileList(next);
  }, []);

  const replaceItems = (next: UploadItem[]) => {
    const previous = latestItems.current;
    publishItems(next);

    if (next.length === 1 && previous.length === 1 && next[0].uid === previous[0].uid && next[0].localFile === previous[0].localFile) {
      // 同一项的重复通知不应重新读取文件，用户可能已经编辑了它的文本。
      return;
    }
    setSourceText("");
    const item = next.length === 1 ? next[0] : undefined;
    if (item?.localFile) readFile(item.localFile, setSourceText, undefined, item.encoding, true);
    else cancelSource();
  };

  const setFileEncoding = (uid: string, encoding: string | undefined, onApplied?: () => void) => {
    const item = latestItems.current.find((entry) => entry.uid === uid);
    if (!item?.localFile || item.encoding === encoding) return;
    const applyEncoding = () => {
      publishItems(latestItems.current.map((entry) => entry.uid === uid ? { ...entry, encoding } : entry));
      onApplied?.();
    };
    // 批量文件在真正处理时才读。改变一项的编码只更新元数据。
    if (latestItems.current.length > 1) {
      applyEncoding();
      return;
    }
    // 重解码成功才替换原文，也防止切换文件后迟到的旧结果复活。
    readFile(item.localFile, (text) => {
      setSourceText(text);
      applyEncoding();
    }, undefined, encoding, true);
  };

  // Let the browser insert the pasted text and preserve its undo history.
  const detachFile = useCallback(() => {
    if (!latestItems.current.length) return;
    cancelSource();
    publishItems([]);
  }, [cancelSource, publishItems]);

  // Typing while a file is decoding supersedes that read, just like replacing it.
  const editSource = useCallback<typeof setSourceText>((value) => {
    if (sourceReader.current) detachFile();
    setSourceText(value);
  }, [detachFile]);
  const resetUpload = () => replaceItems([]);

  const addFiles = (files: File[], options?: { replace?: boolean }) => {
    if (files.length === 0) return;
    const base = options?.replace ? [] : latestItems.current;
    const added: UploadItem[] = files.map((file) => ({
      uid: (file as File & { uid?: string }).uid ?? `local-upload-${++localUid.current}`,
      name: file.name,
      size: file.size,
      status: "done",
      localFile: file,
    }));
    replaceItems([...base, ...added]);
  };

  const handleUploadChange: UploadProps["onChange"] = ({ fileList }: { fileList: UploadFile[] }) => {
    const previousByUid = new Map(latestItems.current.map((item) => [item.uid, item]));
    const nextByUid = new Map<string, UploadItem>();
    for (const file of fileList) {
      const previous = previousByUid.get(file.uid);
      const localFile = file.originFileObj ?? previous?.localFile;
      nextByUid.set(file.uid, {
        uid: file.uid,
        name: file.name,
        status: "done",
        size: file.size,
        originFileObj: file.originFileObj ?? previous?.originFileObj,
        localFile,
        encoding: previous?.localFile === localFile ? previous?.encoding : undefined,
      });
    }
    replaceItems([...nextByUid.values()]);
  };

  const handleFileUpload = (uploadedFile: File) => {
    const current = latestItems.current;
    const uid = (uploadedFile as File & { uid?: string }).uid ?? `local-upload-${++localUid.current}`;
    const item = current.find((entry) => entry.uid === uid);
    // 正常的 antd 链路已在 onChange 收到原始文件。直接调用仍支持普通 File，
    // 也能补齐未携带原始文件的列表项。
    if (item?.localFile !== uploadedFile) {
      const next: UploadItem = { uid, name: uploadedFile.name, size: uploadedFile.size, status: "done", localFile: uploadedFile };
      if (item) replaceItems(current.map((entry) => entry.uid === uid ? { ...entry, localFile: uploadedFile, encoding: undefined } : entry));
      else replaceItems(current.length > 1 ? [...current, next] : [next]);
    }
    return false;
  };

  const handleUploadRemove = (file: UploadFile, stayInBatch = false) => {
    if (stayInBatch && latestItems.current.length === 2) setKeepBatch(true);
    replaceItems(latestItems.current.filter((item) => item.uid !== file.uid));
  };

  return {
    isFileProcessing: pendingReads > 0,
    fileList,
    multipleFiles,
    readFile,
    setFileEncoding,
    sourceText,
    setSourceText: editSource,
    uploadMode,
    singleFileMode,
    setSingleFileMode,
    handleFileUpload,
    handleUploadRemove,
    handleUploadChange,
    detachFile,
    resetUpload,
    addFiles,
  };
};

export default useFileUpload;
