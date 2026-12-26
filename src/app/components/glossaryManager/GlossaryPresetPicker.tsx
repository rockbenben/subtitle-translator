"use client";

import { useState } from "react";
import { Flex, Select, Button, Modal, Input, Popconfirm, Tooltip, App } from "antd";
import { EditOutlined, PlusOutlined, DeleteOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useTranslationContext } from "@/app/components/TranslationContext";
import { useIsMobile } from "@/app/hooks/useIsMobile";

/** 术语表预设的选择 / 新建 / 重命名 / 删除一行。 */
const GlossaryPresetPicker = () => {
  const t = useTranslations("TranslationGlossary");
  const { message } = App.useApp();
  const isMobile = useIsMobile();
  const {
    glossaryPresets = [],
    activeGlossaryPresetId = "",
    setActiveGlossaryPresetId,
    createGlossaryPreset,
    deleteGlossaryPreset,
    renameGlossaryPreset,
  } = useTranslationContext();

  const [createOpen, setCreateOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [presetName, setPresetName] = useState("");

  const handleCreate = () => {
    if (!presetName.trim()) return message.error(t("nameRequired"));
    createGlossaryPreset?.(presetName.trim());
    setCreateOpen(false);
    message.success(t("presetCreated"));
  };
  const handleRename = () => {
    if (!presetName.trim()) return message.error(t("nameRequired"));
    // Guard the toast too: the active preset can be cleared (Select ×) while this
    // modal is open, which would make the rename a no-op — don't claim success then.
    if (activeGlossaryPresetId) {
      renameGlossaryPreset?.(activeGlossaryPresetId, presetName.trim());
      message.success(t("presetRenamed"));
    }
    setRenameOpen(false);
  };

  return (
    <Flex align="center" gap={6} style={{ width: "100%" }}>
      <Select
        style={{ flex: 1, minWidth: 0 }}
        aria-label={t("presetSelect")}
        placeholder={glossaryPresets.length === 0 ? t("presetEmptyHint") : t("presetSelect")}
        value={activeGlossaryPresetId || undefined}
        onChange={(v) => setActiveGlossaryPresetId?.(v)}
        allowClear
        onClear={() => setActiveGlossaryPresetId?.("")}
        options={glossaryPresets.map((p) => ({ label: p.name, value: p.id }))}
      />
      <Flex align="center" gap={4} style={{ flexShrink: 0 }}>
        <Tooltip title={t("presetRename")}>
          <Button type="text" icon={<EditOutlined aria-hidden />} disabled={!activeGlossaryPresetId} aria-label={t("presetRename")} onClick={() => { const preset = glossaryPresets.find((p) => p.id === activeGlossaryPresetId); setPresetName(preset?.name || ""); setRenameOpen(true); }} />
        </Tooltip>
        <Tooltip title={t("presetNew")}>
          <Button type="text" icon={<PlusOutlined aria-hidden />} aria-label={t("presetNew")} onClick={() => { setPresetName(""); setCreateOpen(true); }} />
        </Tooltip>
        <Popconfirm title={t("presetDeleteConfirm")} disabled={!activeGlossaryPresetId} onConfirm={() => { if (activeGlossaryPresetId) { deleteGlossaryPreset?.(activeGlossaryPresetId); message.success(t("presetDeleted")); } }}>
          <Tooltip title={t("presetDelete")}>
            <Button type="text" danger icon={<DeleteOutlined aria-hidden />} disabled={!activeGlossaryPresetId} aria-label={t("presetDelete")} />
          </Tooltip>
        </Popconfirm>
      </Flex>
      <Modal title={t("presetNew")} open={createOpen} onOk={handleCreate} onCancel={() => setCreateOpen(false)} width={isMobile ? "90vw" : undefined}>
        <Input
          placeholder={t("presetNamePlaceholder")}
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          onPressEnter={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            handleCreate();
          }}
          autoFocus
        />
      </Modal>
      <Modal title={t("presetRename")} open={renameOpen} onOk={handleRename} onCancel={() => setRenameOpen(false)} width={isMobile ? "90vw" : undefined}>
        <Input
          placeholder={t("presetNamePlaceholder")}
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          onPressEnter={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            handleRename();
          }}
          autoFocus
        />
      </Modal>
    </Flex>
  );
};

export default GlossaryPresetPicker;
