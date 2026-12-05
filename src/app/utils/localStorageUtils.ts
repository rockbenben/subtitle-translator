// 浏览器「阻止所有 Cookie」/嵌入式 WebView 拒绝存储时,window.localStorage
// 【属性访问本身】抛 SecurityError —— 读路径不护住会让整棵 React 树渲染崩溃
// (仓库没有 error boundary,全站白屏)。读写失败时落到会话级内存 Map:
// 只裸降级成 null 的话,所有 useLocalStorage 背书的受控输入(API key 输入框、
// provider 选择器、导出开关…)写入后 getSnapshot 永远读回默认值 —— 每敲一个
// 键就被弹回,整个设置面板冻死且无任何提示。内存兜底让站点以"会话内可用、
// 不持久化"模式照常工作。
const memoryStore = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

function onStorage(event: StorageEvent) {
  try {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
  } catch {
    return;
  }
  if (event.key === null) {
    memoryStore.clear();
    for (const group of listeners.values()) group.forEach((cb) => cb());
  } else {
    memoryStore.delete(event.key);
    listeners.get(event.key)?.forEach((cb) => cb());
  }
  syncStorageListener();
}

// Keep receiving other tabs' changes while an unmounted tool has session-only values.
function syncStorageListener() {
  if (listeners.size || memoryStore.size) window.addEventListener("storage", onStorage);
  else window.removeEventListener("storage", onStorage);
}

export function subscribeLocalStorage(key: string, cb: () => void): () => void {
  const group = listeners.get(key) ?? new Set<() => void>();
  listeners.set(key, group);
  group.add(cb);
  syncStorageListener();
  return () => {
    group.delete(cb);
    if (!group.size) listeners.delete(key);
    syncStorageListener();
  };
}

export const readLocalStorageRaw = (key: string): string | null => {
  if (typeof window === "undefined") return null;
  const pending = memoryStore.get(key);
  if (pending !== undefined) return pending;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

// 仅在首次遇到存储配额/隐私模式写入失败时提示一次,避免逐字符写入时反复刷屏
let persistWarned = false;

const isQuotaError = (error: unknown): boolean => {
  if (!(error instanceof DOMException)) return false;
  // 标准 QuotaExceededError(22)、Firefox NS_ERROR_DOM_QUOTA_REACHED(1014)、Safari 私密模式
  return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED" || error.code === 22 || error.code === 1014;
};

export const saveToLocalStorage = (key: string, value: unknown) => {
  if (typeof window === "undefined") return;
  let raw: string;
  try {
    raw = String(JSON.stringify(value));
  } catch (error) {
    console.error(`Error serializing key "${key}" for localStorage:`, error);
    return;
  }
  try {
    window.localStorage.setItem(key, raw);
    if (memoryStore.delete(key)) syncStorageListener();
  } catch (error) {
    memoryStore.set(key, raw);
    syncStorageListener();
    console.error(`Error saving key "${key}" to localStorage:`, error);
    if (isQuotaError(error) && !persistWarned) {
      persistWarned = true;
      console.warn("localStorage write failed (quota exceeded or private mode); preferences will not be saved.");
      // 静态 message,不依赖 React 上下文;模块级 flag 保证整个会话只提示一次
      void import("antd").then(({ message }) => {
        message.warning("Browser storage is full or in private mode; settings cannot be saved. / 浏览器存储空间不足或处于隐私模式，设置将无法保存。");
      });
    }
  }
  listeners.get(key)?.forEach((cb) => cb());
};
