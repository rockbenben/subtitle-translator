"use client";

import { App, Button, Dropdown, Tooltip } from "antd";
import { SaveOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";

export default function TranslationSettingsExport({ disabled, onExport }: {
  disabled: boolean;
  onExport: (includeCredentials?: boolean) => Promise<void>;
}) {
  const t = useTranslations("translation");
  const { modal } = App.useApp();

  return (
    <Dropdown
      disabled={disabled}
      trigger={["click"]}
      menu={{
        items: [
          { key: "share", label: t("exportSettingsShare") },
          { key: "backup", label: t("exportSettingsBackup") },
        ],
        onClick: ({ key }) => {
          if (key === "share") return void onExport();
          modal.confirm({
            title: t("exportSettingsBackup"),
            content: t("exportSettingsBackupWarning"),
            onOk: () => onExport(true),
          });
        },
      }}>
      <Tooltip title={t("exportSettingTooltip")}>
        <Button type="text" icon={<SaveOutlined aria-hidden />} size="small" disabled={disabled} aria-label={t("exportSettingTooltip")} />
      </Tooltip>
    </Dropdown>
  );
}
