"use client";

import { useRef, useState, type ComponentProps, type DragEvent, type ReactNode } from "react";
import { App, Button, Card, Space, Tooltip, Upload } from "antd";
import type { UploadProps } from "antd";
import { ClearOutlined, UploadOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import SourceArea from "@/app/components/SourceArea";
import type useFileUpload from "@/app/hooks/useFileUpload";
import { formatRejectedFileNames, isAcceptedFile, partitionAcceptedFiles } from "@/app/utils";

type UploadState = Pick<ReturnType<typeof useFileUpload>, "sourceText" | "setSourceText" | "fileList" | "uploadMode" | "singleFileMode" | "handleFileUpload" | "handleUploadRemove" | "handleUploadChange" | "resetUpload"> & {
  multipleFiles?: ReturnType<typeof useFileUpload>["multipleFiles"];
  addFiles?: ReturnType<typeof useFileUpload>["addFiles"];
};

interface UploadSourceCardProps {
  /** `useFileUpload()` 的返回值整个传进来。 */
  upload: UploadState;
  /** `useTextStats(upload.sourceText)`。 */
  stats: ComponentProps<typeof SourceArea>["stats"];
  fileTypes: { accept: string; label: string };
  /** 提示里的格式列表,默认 `fileTypes.label`。 */
  formatsHint?: string;
  /** 允许一次拖多个文件;仍受 `upload.singleFileMode` 约束。 */
  multiFile?: boolean;
  /** 「清空」按钮在 resetUpload 之外还要清掉的东西(产物、键名…)。 */
  onClear?: () => void;
  /** 源被替换(拖入新文件 / 删文件)时连带清掉的产物。 */
  onSourceChange?: () => void;
  /** 运行中锁定上传、编辑与清空(AGENTS.md「运行中的设置锁」)。 */
  locked?: boolean;
  rows?: number;
  autoSize?: ComponentProps<typeof SourceArea>["autoSize"];
  textDirection?: ComponentProps<typeof SourceArea>["textDirection"];
  className?: string;
  itemRender?: UploadProps["itemRender"];
  /** 与输入内容相关的额外工具。 */
  extraActions?: ReactNode;
  /** 清空时还会重置的状态，例如空输入上已经搭好的操作链。 */
  hasClearableContent?: boolean;
  /** 文件和源文本附带的信息与控件。 */
  children?: ReactNode;
}

/**
 * 「输入区」卡片：拖拽上传、源文本框和输入工具栏。
 *
 * - `disabled={locked || undefined}`:与 AGENTS.md 的 antd 陷阱 #2 一致,不锁时不发显式 false。
 * - `showUploadList` 传裸布尔:Upload 的 disabled 才会连带撤掉文件列表的删除 ✕(陷阱 #3)。
 * - 多文件模式下源文本框只在 `uploadMode === "single"` 时出现(单文件工具永远是 single)。
 */
const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

const UploadSourceCard = ({ upload, stats, fileTypes, formatsHint, multiFile = false, onClear, onSourceChange, locked = false, rows, autoSize, textDirection, className, itemRender, extraActions, hasClearableContent = false, children }: UploadSourceCardProps) => {
  const t = useTranslations("common");
  const { message } = App.useApp();
  const uploadWrapRef = useRef<HTMLDivElement>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const single = !multiFile || upload.singleFileMode;
  const isEmpty = !hasClearableContent && !upload.sourceText && upload.fileList.length === 0 && (upload.multipleFiles?.length ?? 0) === 0;
  const dragging = isDraggingFile && !locked;
  const formatsDisplay = formatsHint ?? fileTypes.label;
  const warnUnsupported = (rejected: readonly Pick<File, "name">[]) => {
    message.warning(t("unsupportedFileFormat", { files: formatRejectedFileNames(rejected), formats: formatsDisplay }));
  };

  const handleCardDragOverCapture = (e: DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (locked) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      return;
    }
    setIsDraggingFile(true);
  };

  const handleCardDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDraggingFile(false);
    }
  };

  const handleCardDropCapture = (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!isFileDrag(e) && files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    if (locked || files.length === 0) return;

    const { accepted, rejected } = partitionAcceptedFiles(files, fileTypes.accept);
    if (rejected.length > 0) warnUnsupported(rejected);
    if (accepted.length === 0) return;

    const filesToAdd = single ? accepted.slice(0, 1) : accepted;
    onSourceChange?.();
    if (upload.addFiles) {
      upload.addFiles(filesToAdd, { replace: single });
    } else {
      if (single) upload.resetUpload();
      for (const file of filesToAdd) upload.handleFileUpload(file);
    }
  };

  return (
    <Card
      className={`upload-source-card${dragging ? " upload-source-card-dragging" : ""}${className ? ` ${className}` : ""}`}
      onDragOverCapture={handleCardDragOverCapture}
      onDragLeave={handleCardDragLeave}
      onDropCapture={handleCardDropCapture}
      title={
        <span className="upload-source-title">
          <span className="upload-source-dot" aria-hidden />
          <span>{t("sourceArea")}</span>
        </span>
      }
      extra={
        <Space size={4} wrap>
          <Tooltip title={t("dragAndDropText")}>
            <Button
              type="text"
              size="small"
              disabled={locked || undefined}
              icon={<UploadOutlined aria-hidden />}
              onClick={() => uploadWrapRef.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>
              {t("uploadFile")}
            </Button>
          </Tooltip>
          <Tooltip title={t("resetUploadTooltip")}>
            <Button
              type="text"
              size="small"
              danger
              disabled={locked || isEmpty || undefined}
              icon={<ClearOutlined aria-hidden />}
              aria-label={t("clearAll")}
              onClick={() => {
                upload.resetUpload();
                onClear?.();
                message.success(t("resetUploadSuccess"));
              }}>
              {t("clearAll")}
            </Button>
          </Tooltip>
          {extraActions}
        </Space>
      }>
      <div ref={uploadWrapRef} className={upload.fileList.length > 0 ? "upload-source-files" : "upload-source-files-empty"}>
        <Upload
          disabled={locked || undefined}
          customRequest={({ file }) => {
            onSourceChange?.();
            upload.handleFileUpload(file as File);
          }}
          accept={fileTypes.accept}
          multiple={!single}
          showUploadList
          beforeUpload={(file, batchFiles) => {
            if (!isAcceptedFile(file, fileTypes.accept)) {
              const batch = batchFiles?.length ? batchFiles : [file];
              const rejected = batch.filter((item) => !isAcceptedFile(item, fileTypes.accept));
              if (rejected[0] === file) warnUnsupported(rejected);
              return Upload.LIST_IGNORE;
            }
            if (single) upload.resetUpload();
            return undefined;
          }}
          onRemove={(file) => {
            onSourceChange?.();
            return upload.handleUploadRemove(file);
          }}
          onChange={upload.handleUploadChange}
          fileList={upload.fileList}
          itemRender={itemRender}
        />
        {upload.uploadMode !== "single" && (
          <div className="upload-source-multi-hint">
            {!locked && (
              <>
                <span>{t("dropFilesHere")}</span>
                <span aria-hidden> · </span>
              </>
            )}
            <span>{t("supportedFormats")}</span>{" "}
            <span className="font-mono">{formatsDisplay}</span>
          </div>
        )}
      </div>
      {upload.uploadMode === "single" && (
        <div className="upload-source-editor">
          <SourceArea
            variant="borderless"
            textDirection={textDirection}
            locked={locked}
            sourceText={upload.sourceText}
            setSourceText={upload.setSourceText}
            stats={stats}
            placeholder={`${t("pasteUploadContent")}\n${t("supportedFormats")} ${formatsDisplay}`}
            ariaLabel={t("sourceArea")}
            rows={rows}
            autoSize={autoSize}
          />
        </div>
      )}
      {children && <div className="upload-source-extra">{children}</div>}
    </Card>
  );
};

export default UploadSourceCard;
