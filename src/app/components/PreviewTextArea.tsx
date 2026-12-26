"use client";

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ComponentProps } from "react";
import { Button, Input, Tooltip, type GetRef } from "antd";
import { useTranslations } from "next-intl";
import { getTextPreview, needsHorizontalScroll, needsTextPreview } from "@/app/lib/largeTextPolicy";
import { normalizeNewlines } from "@/app/utils/textUtils";
import StatsFooter from "./StatsFooter";

// Intercept before the native editor lays out the whole pasted document.
export function interceptLargePaste(event: ClipboardEvent<HTMLTextAreaElement>, replace: (text: string) => void, onFullPaste?: () => void) {
  const { selectionStart, selectionEnd, value } = event.currentTarget;
  const pasted = event.clipboardData.getData("text/plain");
  if (!pasted) return;
  if (selectionStart === 0 && selectionEnd === value.length) onFullPaste?.();
  const next = value.slice(0, selectionStart) + normalizeNewlines(pasted) + value.slice(selectionEnd);
  if (needsTextPreview(next)) {
    event.preventDefault();
    replace(next);
  }
}

// External editing controls can share the same document-bound override.
function usePreviewOverride(value: string, enabled: boolean, documentId?: unknown) {
  const [override, setOverride] = useState<{ text: string; documentId: unknown } | null>(null);
  const editing = enabled && override?.text === value && override.documentId === documentId;
  if (override && !editing) setOverride(null);
  return { editing, setOverride: (text: string | null) => setOverride(text === null ? null : { text, documentId }) };
}

type Props = Omit<ComponentProps<typeof Input.TextArea>, "value" | "onChange"> & {
  editOverride?: ReturnType<typeof usePreviewOverride>;
  value: string;
  onEdit?: (value: string) => void;
  onFullPaste?: () => void;
  stats?: ReturnType<typeof getTextPreview> & { charCount?: string; lineCount?: string };
  showStats?: boolean;
  documentId?: unknown;
};

export function useSnippetEditor(
  value: string,
  onEdit: (text: string) => void,
  { stats, documentId, startOnNewLine }: Pick<Props, "stats" | "documentId"> & { startOnNewLine?: boolean } = {},
) {
  const ref = useRef<GetRef<typeof Input.TextArea>>(null);
  const caret = useRef<number | null>(null);
  const preview = useMemo(() => stats ?? getTextPreview(value), [stats, value]);
  const editOverride = usePreviewOverride(value, preview.isTooLong, documentId);
  const readOnly = preview.isTooLong && !editOverride.editing;

  useEffect(() => {
    const pos = caret.current;
    caret.current = null;
    const field = ref.current?.resizableTextArea?.textArea;
    if (pos === null || !field || field.readOnly) return;
    field.focus();
    field.setSelectionRange(pos, pos);
  }, [value]);

  function insert(snippet: string) {
    const field = ref.current?.resizableTextArea?.textArea;
    if (readOnly || !field || field.readOnly || field.disabled) return;
    const focused = document.activeElement === field;
    const start = focused ? field.selectionStart : value.length;
    const end = focused ? field.selectionEnd : value.length;
    if (startOnNewLine && start > 0 && value[start - 1] !== "\n") snippet = "\n" + snippet;
    const next = value.slice(0, start) + snippet + value.slice(end);
    const pos = start + snippet.length;
    if (next === value) field.setSelectionRange(pos, pos);
    else caret.current = pos;
    if (editOverride.editing) editOverride.setOverride(next);
    onEdit(next);
  }

  return { field: { ref, value, onEdit, stats: preview, documentId, editOverride }, readOnly, insert };
}

export default function PreviewTextArea({
  value, onEdit, onFullPaste, onPaste, stats, showStats = true, documentId, readOnly, allowClear, style, editOverride, ...props
}: Props) {
  const t = useTranslations("common");
  const preview = stats ?? getTextPreview(value);
  const locked = readOnly || props.disabled || !onEdit;
  // Only accept updates from this editor. File replacements, processing locks
  // and external changes must restore protection before the next DOM commit.
  const localOverride = usePreviewOverride(value, !locked && preview.isTooLong, documentId);
  const { editing, setOverride } = editOverride ?? localOverride;
  const truncated = preview.isTooLong && !editing;
  const displayed = truncated ? preview.displayText : value;
  const horizontal = editing || needsHorizontalScroll(displayed);
  const editable = !locked && !truncated;

  const action = !locked && preview.isTooLong && (
    <Tooltip title={editing ? undefined : t("editAnywayHint")}>
      <Button type="link" size="small" onClick={() => setOverride(editing ? null : value)}>
        {t(editing ? "backToPreview" : "editAnyway")}
      </Button>
    </Tooltip>
  );

  return (
    <>
      <Input.TextArea
        {...props}
        value={displayed}
        onChange={editable ? (event) => {
          const text = event.target.value;
          if (editing) setOverride(text);
          onEdit(text);
        } : undefined}
        onPaste={editable ? (event) => {
          onPaste?.(event);
          if (event.defaultPrevented) return;
          const el = event.currentTarget;
          if (editing && (el.selectionStart !== 0 || el.selectionEnd !== value.length)) return;
          interceptLargePaste(event, (text) => {
            setOverride(null);
            onEdit(text);
          }, onFullPaste);
        } : undefined}
        style={horizontal ? { ...style, whiteSpace: "pre", overflowWrap: "normal" } : style}
        wrap={horizontal ? "off" : props.wrap}
        autoSize={preview.isTooLong ? false : props.autoSize}
        allowClear={editable && allowClear}
        readOnly={!editable}
      />
      {showStats && stats?.charCount && stats.lineCount && value
        ? <StatsFooter charCount={stats.charCount} lineCount={stats.lineCount} isReadOnly={truncated} action={action} />
        : action}
    </>
  );
}
