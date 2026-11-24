"use client";

import { FloatButton } from "antd";
import { VerticalAlignTopOutlined } from "@ant-design/icons";
import { useTranslations } from "next-intl";

/**
 * Floating "back to top" button. Visible when user scrolls past the
 * viewport. Uses shape="square" so borderRadiusLG (12px) creates a soft
 * rounded-square control consistent with the Craft Studio surface tokens.
 */
const BackTop = () => {
  const t = useTranslations();
  return <FloatButton.BackTop shape="square" icon={<VerticalAlignTopOutlined />} visibilityHeight={400} aria-label={t("common.backToTop")} />;
};

export default BackTop;
