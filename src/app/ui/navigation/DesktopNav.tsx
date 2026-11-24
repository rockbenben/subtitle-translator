"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import Link from "next/link";
import { Avatar, Button, Dropdown, Flex } from "antd";
import { DownOutlined, ExportOutlined } from "@ant-design/icons";
import type { NavGroup } from "@/app/components/projects";
import type { ToolGroup } from "@/app/lib/toolRegistry";

const HOVER_QUERY = "(hover: hover) and (pointer: fine)";

function subscribeToHover(onChange: () => void) {
  const query = window.matchMedia(HOVER_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

type OpenGroup = { key: NavGroup["key"]; keyboard: boolean };

export function DesktopNav({ groups, currentKey, currentGroup, label }: { groups: NavGroup[]; currentKey: string; currentGroup?: ToolGroup; label: string }) {
  const [open, setOpen] = useState<OpenGroup | null>(null);
  const keyboardActivation = useRef<NavGroup["key"] | null>(null);
  const supportsHover = useSyncExternalStore(subscribeToHover, () => window.matchMedia(HOVER_QUERY).matches, () => false);
  const triggers: ("hover" | "click")[] = supportsHover && !open?.keyboard ? ["hover", "click"] : ["click"];

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [open]);

  return (
    <nav aria-label={label} className="nav-primary">
      {groups.map((group) => {
        const isOpen = open?.key === group.key;
        const keyboardOpen = isOpen && open.keyboard;
        const isCurrentGroup = group.key === currentGroup || group.items.some((item) => item.key === currentKey);
        const wide = group.items.length >= 5;
        const triggerId = "nav-trigger-" + group.key;
        const panelId = "nav-panel-" + group.key;

        const closeAndRestoreFocus = () => {
          document.getElementById(triggerId)?.focus();
          setOpen(null);
        };

        const items = group.items.map((item) => {
          const content = (
            <Flex align="center" gap={8}>
              <Avatar aria-hidden shape="square" size={32} className="shrink-0" icon={item.icon} style={{ backgroundColor: "var(--bg-subtle)", color: "inherit" }} />
              <div className="min-w-0 flex-1">
                <Flex align="center" gap={4}>
                  <span className="truncate font-medium">{item.title}</span>
                  {item.href.startsWith("https://") && <ExportOutlined aria-hidden className="shrink-0 text-xs opacity-60" />}
                </Flex>
                {item.description && <div className="truncate text-xs text-[var(--text-secondary)]">{item.description}</div>}
              </div>
            </Flex>
          );
          const linkProps = {
            href: item.href,
            tabIndex: keyboardOpen ? undefined : -1,
            onKeyDown: (event: KeyboardEvent<HTMLAnchorElement>) => {
              if (event.key === "Enter") event.stopPropagation();
            },
          };

          return {
            key: item.key,
            label: item.external ? (
              <a {...linkProps} target="_blank" rel="noopener noreferrer">{content}</a>
            ) : (
              <Link {...linkProps} prefetch={false} aria-current={item.key === currentKey ? "page" : undefined}>{content}</Link>
            ),
          };
        });

        return (
          <Dropdown
            key={group.key}
            trigger={triggers}
            mouseEnterDelay={0.25}
            mouseLeaveDelay={0.2}
            autoFocus={keyboardOpen}
            open={isOpen}
            onOpenChange={(next) => {
              const byKeyboard = keyboardActivation.current === group.key;
              if (byKeyboard) keyboardActivation.current = null;
              setOpen((current) => {
                if (byKeyboard) return !next && current?.keyboard ? null : { key: group.key, keyboard: true };
                if (next) return current?.keyboard || current?.key === group.key ? current : { key: group.key, keyboard: false };
                return current?.key === group.key ? null : current;
              });
            }}
            destroyOnHidden
            menu={{
              items,
              tabIndex: -1,
              selectable: true,
              selectedKeys: [currentKey],
              style: {
                display: "grid",
                gridTemplateColumns: wide ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)",
                gap: 4,
                width: wide ? 560 : 300,
                maxWidth: "calc(100vw - 32px)",
                maxHeight: "calc(100dvh - 80px)",
                overflowY: "auto",
              },
              onClick: () => {
                if (keyboardOpen) closeAndRestoreFocus();
                else setOpen(null);
              },
            }}
            styles={{ itemContent: { minWidth: 0 } }}
            popupRender={(menu) => {
              const panel = (
                <div
                  ref={(panel) => {
                    if (keyboardOpen && panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
                  }}
                  id={panelId}
                  role="group"
                  aria-labelledby={triggerId}
                  tabIndex={-1}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      closeAndRestoreFocus();
                      return;
                    }
                    if (event.key !== "Tab") return;
                    event.stopPropagation();
                    const panel = event.currentTarget;
                    const links = panel.querySelectorAll("a");
                    const boundary = event.shiftKey ? links[0] : links[links.length - 1];
                    if (event.target === boundary || (event.shiftKey && event.target === panel)) closeAndRestoreFocus();
                  }}>
                  {menu}
                </div>
              );
              // Give Dropdown an autofocus target only for keyboard activation.
              return keyboardOpen ? panel : <>{panel}</>;
            }}>
            <span className="shrink-0">
              <Button
                id={triggerId}
                color={isCurrentGroup ? "primary" : "default"}
                variant="text"
                icon={<DownOutlined aria-hidden className="text-xs opacity-70" />}
                iconPlacement="end"
                style={{ backgroundColor: isCurrentGroup ? "var(--accent-soft)" : isOpen ? "var(--bg-subtle)" : undefined }}
                aria-controls={isOpen ? panelId : undefined}
                aria-expanded={isOpen}
                onClick={(event) => {
                  // Let Dropdown handle the click so its pending hover delay is cleared.
                  keyboardActivation.current = event.detail === 0 ? group.key : null;
                }}>
                {group.label}
              </Button>
            </span>
          </Dropdown>
        );
      })}
    </nav>
  );
}
