"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, Drawer, Flex } from "antd";
import {
  DiscordOutlined,
  DownOutlined,
  ExportOutlined,
  MessageOutlined,
  QqOutlined,
  SendOutlined,
} from "@ant-design/icons";
import type { NavGroup } from "@/app/components/projects";
import type { ToolGroup } from "@/app/lib/toolRegistry";
import { SOCIAL_LINKS } from "./config";

interface MobileNavDrawerProps {
  open: boolean;
  onClose: () => void;
  placement: "left" | "right";
  title: string;
  navGroups: NavGroup[];
  currentMenuKey: string;
  currentGroup?: ToolGroup;
  feedbackHrefUrl: string;
  feedbackLabel: string;
  isChinese: boolean;
}

export default function MobileNavDrawer({
  open,
  onClose,
  placement,
  title,
  navGroups,
  currentMenuKey,
  currentGroup,
  feedbackHrefUrl,
  feedbackLabel,
  isChinese,
}: MobileNavDrawerProps) {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const group of navGroups) {
      if (group.key === currentGroup || group.items.some((item) => item.key === currentMenuKey)) {
        initial[group.key] = true;
      }
    }
    return initial;
  });

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <Drawer
      title={title}
      placement={placement}
      open={open}
      onClose={onClose}
      destroyOnHidden
      styles={{ body: { padding: "8px 12px" } }}
      footer={
        <Flex gap={8} wrap>
          {isChinese && (
            <Button size="small" icon={<QqOutlined />} href={SOCIAL_LINKS.qq} target="_blank" rel="noopener noreferrer nofollow">
              QQ 群
            </Button>
          )}
          <Button size="small" icon={<DiscordOutlined />} href={SOCIAL_LINKS.discord} target="_blank" rel="noopener noreferrer nofollow">
            Discord
          </Button>
          <Button size="small" icon={<SendOutlined />} href={SOCIAL_LINKS.telegram} target="_blank" rel="noopener noreferrer nofollow">
            Telegram
          </Button>
        </Flex>
      }>
      <nav aria-label={title} className="flex flex-col gap-1">
        {navGroups.map((group) => {
          const isOpen = !!expandedGroups[group.key];
          const panelId = `mobile-nav-group-${group.key}`;
          const visibleItems = group.items.filter((item) => item.key !== "feedback");
          return (
            <div key={group.key}>
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => toggleGroup(group.key)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 bg-transparent px-2.5 py-2 text-start text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]">
                <span className="flex min-w-0 items-center gap-2.5">
                  <span aria-hidden className="inline-flex shrink-0 text-[var(--text-secondary)]">
                    {group.icon}
                  </span>
                  <span className="truncate">{group.label}</span>
                </span>
                <DownOutlined
                  aria-hidden
                  className="shrink-0 text-xs text-[var(--text-tertiary)] transition-transform duration-150"
                  style={{ transform: isOpen ? "rotate(180deg)" : undefined }}
                />
              </button>
              {isOpen && (
                <ul id={panelId} className="m-0 flex list-none flex-col gap-0.5 py-1 ps-6 pe-1">
                  {visibleItems.map((item) => {
                    const isActive = item.key === currentMenuKey;
                    const itemClass = `flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm no-underline transition-colors ${
                      isActive
                        ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    }`;
                    return (
                      <li key={item.key}>
                        {item.external ? (
                          <a href={item.href} target="_blank" rel="noopener noreferrer" onClick={onClose} className={itemClass}>
                            <span aria-hidden className="inline-flex shrink-0">{item.icon}</span>
                            <span className="min-w-0 flex-1 truncate">{item.title}</span>
                            <ExportOutlined aria-hidden className="shrink-0 text-xs opacity-60" />
                          </a>
                        ) : (
                          <Link
                            href={item.href}
                            prefetch={false}
                            aria-current={isActive ? "page" : undefined}
                            onClick={onClose}
                            className={itemClass}>
                            <span aria-hidden className="inline-flex shrink-0">{item.icon}</span>
                            <span className="min-w-0 flex-1 truncate">{item.title}</span>
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}

        <Link
          href={feedbackHrefUrl}
          prefetch={false}
          onClick={onClose}
          className="mt-1 flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium text-[var(--text-primary)] no-underline hover:bg-[var(--bg-subtle)]">
          <MessageOutlined aria-hidden className="text-[var(--text-secondary)]" />
          <span>{feedbackLabel}</span>
        </Link>
      </nav>
    </Drawer>
  );
}
