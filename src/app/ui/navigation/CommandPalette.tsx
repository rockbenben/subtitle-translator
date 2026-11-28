"use client";

import { openExternalLink } from "@/app/desktop/externalLink";

import React, { useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar, Button, Empty, Flex, Input, Modal, theme } from "antd";
import type { InputRef } from "antd";
import { SearchOutlined, PushpinFilled, HistoryOutlined, EnterOutlined } from "@ant-design/icons";
import { useLocale, useTranslations } from "next-intl";
import { projects, TOOL_KEYWORDS, toolHref } from "@/app/components/projects";
import { groupOf, TOOL_GROUPS, type ToolGroup, type ToolKey } from "@/app/lib/toolRegistry";
import { useMounted } from "@/app/hooks/useMounted";
import { usePinnedTools, useRecentTools } from "@/app/hooks/useToolHistory";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  standaloneTool?: ToolKey;
}

interface ResolvedTool {
  toolKey: ToolKey;
  key: string;
  title: string;
  description: string;
  group: ToolGroup;
  groupLabel: string;
  icon: React.ReactNode;
  keywords: string;
}

interface PaletteRow {
  rowKey: string;
  item: ResolvedTool;
}

interface PaletteSection {
  id: string;
  label: string;
  icon?: React.ReactNode;
  rows: PaletteRow[];
}

export function CommandPalette({ open, onClose, standaloneTool }: CommandPaletteProps) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations();
  const { token } = theme.useToken();
  const mounted = useMounted();
  const { pinnedTools } = usePinnedTools();
  const { recentTools } = useRecentTools();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);
  const listboxId = useId();
  const inputRef = useRef<InputRef>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }

  const allTools = useMemo<ResolvedTool[]>(() => {
    return projects.map((p) => {
      const group = groupOf(p.toolKey);
      return {
        toolKey: p.toolKey,
        key: p.key,
        title: t(p.titleKey),
        description: t(p.descriptionKey),
        group,
        groupLabel: t(`navigation.${group}`),
        icon: p.icon,
        keywords: TOOL_KEYWORDS[p.toolKey].join(" ").toLowerCase(),
      };
    });
  }, [t]);

  const byKey = useMemo(() => new Map(allTools.map((item) => [item.toolKey, item])), [allTools]);

  const sections = useMemo<PaletteSection[]>(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const scored: Array<{ item: ResolvedTool; score: number }> = [];
      for (const item of allTools) {
        const titleLower = item.title.toLowerCase();
        const descLower = item.description.toLowerCase();
        const slugLower = item.key.toLowerCase();
        let score = 0;
        if (titleLower.startsWith(q)) score = 4;
        else if (titleLower.includes(q)) score = 3;
        else if (slugLower.includes(q) || item.keywords.includes(q)) score = 2;
        else if (descLower.includes(q)) score = 1;
        if (score > 0) scored.push({ item, score });
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored.length === 0) return [];
      return [
        {
          id: "search-results",
          label: t("common.quickJump"),
          rows: scored.map(({ item }) => ({ rowKey: `hit-${item.key}`, item })),
        },
      ];
    }

    const list: PaletteSection[] = [];
    if (mounted && pinnedTools.length > 0) {
      const rows = pinnedTools
        .map((k) => byKey.get(k))
        .filter((item): item is ResolvedTool => Boolean(item))
        .map((item) => ({ rowKey: `pin-${item.key}`, item }));
      if (rows.length > 0) {
        list.push({ id: "pinned", label: t("common.pinnedTools"), icon: <PushpinFilled aria-hidden />, rows });
      }
    }

    if (mounted && recentTools.length > 0) {
      const pinnedSet = new Set(pinnedTools);
      const rows = recentTools
        .filter((k) => !pinnedSet.has(k))
        .map((k) => byKey.get(k))
        .filter((item): item is ResolvedTool => Boolean(item))
        .slice(0, 4)
        .map((item) => ({ rowKey: `recent-${item.key}`, item }));
      if (rows.length > 0) {
        list.push({ id: "recent", label: t("common.recentTools"), icon: <HistoryOutlined aria-hidden />, rows });
      }
    }

    for (const group of TOOL_GROUPS) {
      const rows = allTools.filter((item) => item.group === group).map((item) => ({ rowKey: `${group}-${item.key}`, item }));
      if (rows.length > 0) {
        list.push({ id: group, label: t(`navigation.${group}`), rows });
      }
    }

    return list;
  }, [allTools, byKey, mounted, pinnedTools, query, recentTools, t]);

  const flatRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const safeActiveIndex = flatRows.length === 0 ? 0 : Math.min(activeIndex, flatRows.length - 1);

  const activeRow = flatRows[safeActiveIndex];
  const optionId = (row: PaletteRow) => `${listboxId}-${row.rowKey}`;
  const selectItem = (item: ResolvedTool) => {
    onClose();
    const href = toolHref(locale, item.toolKey, standaloneTool);
    if (href.startsWith("/")) router.push(href);
    else void openExternalLink(href);
  };

  const moveSelection = (delta: number) => {
    if (flatRows.length === 0) return;
    const next = (safeActiveIndex + delta + flatRows.length) % flatRows.length;
    setActiveIndex(next);
    itemRefs.current[next]?.scrollIntoView?.({ block: "nearest" });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Safari can report keyCode 229 after compositionend on the confirming keystroke.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveSelection(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveSelection(-1);
    } else if (e.key === "Enter") {
      if (activeRow) {
        e.preventDefault();
        selectItem(activeRow.item);
      }
    }
  };

  let cursor = 0;

  return (
    <Modal
      open={open}
      title={<span className="sr-only">{t("common.quickJump")}</span>}
      onCancel={onClose}
      footer={(
        <Flex align="center" justify="space-between" className="px-3.5 py-2 text-xs" style={{ borderTop: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillQuaternary, color: token.colorTextTertiary }}>
          <span>{t("common.commandPaletteHint")}</span>
          <span className="font-mono">{flatRows.length}</span>
        </Flex>
      )}
      closable={false}
      destroyOnHidden
      width={580}
      afterOpenChange={(visible) => {
        if (visible) inputRef.current?.focus();
      }}
      styles={{
        container: { padding: 0, overflow: "hidden" },
        header: { margin: 0 },
        body: { padding: 0 },
        footer: { marginTop: 0 },
      }}>
      <div
        style={{
          padding: "12px 14px",
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgElevated,
        }}>
        <Input
          ref={inputRef}
          allowClear
          variant="borderless"
          size="large"
          prefix={<SearchOutlined aria-hidden style={{ color: token.colorTextTertiary, marginInlineEnd: 6 }} />}
          placeholder={t("common.searchToolsPlaceholder")}
          role="combobox"
          aria-label={t("common.quickJump")}
          aria-expanded={flatRows.length > 0}
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          style={{ paddingInline: 2, fontSize: 15 }}
        />
      </div>

      {flatRows.length === 0 && (
        <div role="status" style={{ paddingBlock: 32, background: token.colorBgElevated }}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("common.noMatches")} />
        </div>
      )}
      <div
        id={listboxId}
        hidden={flatRows.length === 0}
        role="listbox"
        aria-label={t("common.quickJump")}
        style={{
          maxHeight: "min(60vh, 420px)",
          overflowY: "auto",
          padding: 8,
          background: token.colorBgElevated,
        }}>
        {sections.map((section) => (
          <div key={section.id} role="group" aria-labelledby={`${listboxId}-${section.id}`} style={{ marginBottom: 8 }}>
            <div
              id={`${listboxId}-${section.id}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 10px 4px",
                fontSize: 11.5,
                fontWeight: 600,
                color: token.colorTextTertiary,
              }}>
              {section.icon}
              <span>{section.label}</span>
            </div>
            {section.rows.map((row) => {
              const idx = cursor++;
              const isActive = idx === safeActiveIndex;
              return (
                <Button
                  key={row.rowKey}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  block
                  color={isActive ? "primary" : "default"}
                  variant="text"
                  id={optionId(row)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={isActive}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(row.item)}
                  styles={{
                    root: { height: "auto", padding: "8px 10px", textAlign: "start", backgroundColor: isActive ? token.colorPrimaryBg : undefined },
                    content: { width: "100%", minWidth: 0 },
                  }}>
                  <Flex component="span" align="center" gap={12}>
                    <Avatar aria-hidden shape="square" size={32} className="shrink-0" icon={row.item.icon} style={{ backgroundColor: token.colorFillQuaternary, color: "inherit" }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{row.item.title}</span>
                      <span className="block truncate text-xs" style={{ color: token.colorTextSecondary }}>{row.item.description}</span>
                    </span>
                    <Flex component="span" align="center" gap={6} className="text-xs whitespace-nowrap" style={{ color: token.colorTextTertiary }}>
                      <span>{row.item.groupLabel}</span>
                      {isActive && <EnterOutlined aria-hidden style={{ color: token.colorPrimary }} />}
                    </Flex>
                  </Flex>
                </Button>
              );
            })}
          </div>
        ))}
      </div>

    </Modal>
  );
}
