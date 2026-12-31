import { translationTools } from "./offline-page-scope.js";

// Keep the original cache and index names so installed pages survive upgrades.
export const cacheName = "translation-pages-v1";
export const indexPath = "/translation-offline-index/";
export const pageGroups = {
  translation: {
    tools: translationTools,
    requireWorker: true,
  },
};

/** @param {string} locale @param {string} tool */
export function offlinePagePath(locale, tool) {
  return "/" + locale + (tool ? "/" + tool : "");
}

/** @param {string} path */
export function isOfflinePage(path) {
  const match = /^\/([a-z]{2}(?:-hant)?)(?:\/([^/]+))?\/?$/.exec(path);
  return Boolean(match && Object.values(pageGroups).some(group => group.tools.includes(match[2] ?? "")));
}

export const assetFile = String.raw`(?:chunks|media)/[\w.-]+\.(?:js|css|woff2|txt)`;
