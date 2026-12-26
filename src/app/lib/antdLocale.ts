import type { Locale } from "antd/es/locale";

const ANTD_LOCALE_LOADERS: Record<string, () => Promise<{ default: Locale }>> = {
  zh: () => import("antd/locale/zh_CN"),
  "zh-hant": () => import("antd/locale/zh_TW"),
  pt: () => import("antd/locale/pt_BR"),
  es: () => import("antd/locale/es_ES"),
  hi: () => import("antd/locale/hi_IN"),
  ar: () => import("antd/locale/ar_EG"),
  fr: () => import("antd/locale/fr_FR"),
  de: () => import("antd/locale/de_DE"),
  ja: () => import("antd/locale/ja_JP"),
  ko: () => import("antd/locale/ko_KR"),
  ru: () => import("antd/locale/ru_RU"),
  vi: () => import("antd/locale/vi_VN"),
  th: () => import("antd/locale/th_TH"),
  tr: () => import("antd/locale/tr_TR"),
  bn: () => import("antd/locale/bn_BD"),
  id: () => import("antd/locale/id_ID"),
  it: () => import("antd/locale/it_IT"),
  hu: () => import("antd/locale/hu_HU"),
};

/**
 * Pick only the Ant Design locale sections consumed by components in this app,
 * avoiding serializing unused heavy sections (Form, DatePicker, Calendar, etc.)
 * into every static HTML/RSC payload.
 */
function pickAntdLocale(full: Locale): Locale {
  return {
    locale: full.locale,
    global: full.global,
    Modal: full.Modal,
    Popconfirm: full.Popconfirm,
    Empty: full.Empty,
    Pagination: full.Pagination,
    Upload: full.Upload,
    Table: full.Table,
  };
}

/**
 * Load the pruned Ant Design locale bundle matching an app locale code.
 * Returns `undefined` for `en` or unrecognized locales so ConfigProvider falls
 * back to Ant Design's built-in `en_US` with zero serialized payload.
 */
export async function loadAntdLocale(locale: string): Promise<Locale | undefined> {
  const loader = ANTD_LOCALE_LOADERS[locale];
  if (!loader) return undefined;
  const mod = await loader();
  return pickAntdLocale(mod.default);
}
