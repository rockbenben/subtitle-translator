"use client";

import { useState, type DragEvent } from "react";
import { App } from "antd";
import { useTranslations } from "next-intl";
import { formatRejectedFileNames, partitionAcceptedFiles } from "@/app/utils";

const isFileDrag = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

export function useFileDrop(onFiles: (files: File[]) => void, locked = false) {
  const [dragging, setDragging] = useState(false);
  const dropProps = {
    onDragOverCapture(event: DragEvent<HTMLElement>) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (locked) event.dataTransfer.dropEffect = "none";
      else setDragging(true);
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDropCapture(event: DragEvent<HTMLElement>) {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!isFileDrag(event) && !files.length) return;
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      if (!locked && files.length) onFiles(files);
    },
  };
  return { isDraggingFile: dragging && !locked, dropProps };
}

/** Picker and drop use the same acceptance rules. A rejected batch preserves the current source. */
export function useSingleFileDrop(types: { accept: string; label: string }, onFile: (file: File) => void) {
  const { message } = App.useApp();
  const t = useTranslations("common");
  const handleFiles = (files: File[]) => {
    const { accepted, rejected } = partitionAcceptedFiles(files, types.accept);
    if (rejected.length) {
      message.warning(t("unsupportedFileFormat", { files: formatRejectedFileNames(rejected), formats: types.label }));
    }
    if (accepted.length) onFile(accepted[0]);
  };
  const drop = useFileDrop(handleFiles);
  return { ...drop, handleFiles };
}
