// IndexedDB storage utility for translation cache
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from "idb";

const DB_NAME = "tools-by-ai";
const DB_VERSION = 2;
const STORE_NAME = "translation-cache";
const UPDATED_AT_INDEX = "updatedAt";

// Soft origin storage ceiling: 1 GiB (or 25% of browser origin quota when smaller),
// checked via O(1) navigator.storage.estimate() to avoid O(N) store.count() scans.
export const TRANSLATION_CACHE_MAX_STORAGE_BYTES = 1024 ** 3;
export const TRANSLATION_CACHE_QUOTA_RATIO = 0.25;
// Fallback ceiling only when StorageManager.estimate() is unavailable.
export const TRANSLATION_CACHE_FALLBACK_MAX_ENTRIES = 3_000_000;
export const TRANSLATION_CACHE_PRUNE_BATCH = 20_000;
export const TRANSLATION_CACHE_CHECK_INTERVAL = 2_000;
// Cooldown between soft prunes so Chromium LevelDB compaction lag cannot trigger back-to-back wipes.
export const TRANSLATION_CACHE_SOFT_PRUNE_COOLDOWN_MS = 60_000;
// Soft pruning leaves entries written within the last hour untouched; hard QuotaExceededError ignores this.
export const TRANSLATION_CACHE_RECENT_PROTECT_MS = 60 * 60 * 1000;

export interface CacheRecord {
  text: string;
  updatedAt: number;
}

// v1 entries are plain strings (unindexed); v2 entries carry updatedAt for O(batch) oldest-first pruning.
export type StoredCacheValue = string | CacheRecord;

interface TranslationCacheDB extends DBSchema {
  "translation-cache": {
    key: string;
    value: StoredCacheValue;
    indexes: { updatedAt: number };
  };
}

const unwrapValue = (value: StoredCacheValue | undefined): string | null =>
  typeof value === "string" ? value : value?.text ?? null;

export const getEffectiveStorageLimit = (quota: number | undefined): number => {
  if (typeof quota === "number" && Number.isFinite(quota) && quota > 0) {
    return Math.min(TRANSLATION_CACHE_MAX_STORAGE_BYTES, Math.floor(quota * TRANSLATION_CACHE_QUOTA_RATIO));
  }
  return TRANSLATION_CACHE_MAX_STORAGE_BYTES;
};

// Same quota error shapes as localStorageUtils (standard 22 / Firefox 1014), structural for cross-realm IDB errors.
export const isTranslationCacheQuotaError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014;
};

let dbPromise: Promise<IDBPDatabase<TranslationCacheDB>> | null = null;
let mayHaveLegacy = true;
let writesUntilCheck = 0;
let pruneInFlight = false;
let lastSoftPruneAt = 0;
let clearGeneration = 0;
let quotaWarned = false;
let quotaEvictPromise: Promise<number> | null = null;

const getDB = (): Promise<IDBPDatabase<TranslationCacheDB>> => {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available in SSR"));
  }

  if (!dbPromise) {
    let wasBlocked = false;
    let rejectBlocked: ((error: Error) => void) | undefined;

    const rawOpen = openDB<TranslationCacheDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, _newVersion, tx) {
        const store = db.objectStoreNames.contains(STORE_NAME)
          ? tx.objectStore(STORE_NAME)
          : db.createObjectStore(STORE_NAME);
        if (!store.indexNames.contains(UPDATED_AT_INDEX)) {
          store.createIndex(UPDATED_AT_INDEX, UPDATED_AT_INDEX);
        }
        if (oldVersion === 0) {
          mayHaveLegacy = false;
        }
      },
      blocked() {
        // Rare: an older pre-v2 tab holds v1 open without a blocking() handler.
        // Fail fast so callers degrade to cache-miss instead of hanging at 0%.
        wasBlocked = true;
        dbPromise = null;
        rejectBlocked?.(new Error("IndexedDB upgrade blocked by an older open tab"));
      },
      blocking(_currentVersion, _blockedVersion, event) {
        (event.target as IDBDatabase | null)?.close?.();
        dbPromise = null;
      },
      terminated() {
        dbPromise = null;
      },
    });

    const managedOpen = rawOpen.then((db) => {
      if (wasBlocked) {
        db?.close?.();
        throw new Error("IndexedDB upgrade blocked by an older open tab");
      }
      return db;
    });

    const blockedPromise = new Promise<never>((_resolve, reject) => {
      rejectBlocked = reject;
    });
    blockedPromise.catch(() => undefined);

    dbPromise = Promise.race([managedOpen, blockedPromise]).catch((error) => {
      dbPromise = null;
      throw error;
    });
    managedOpen.catch(() => undefined);
  }

  return dbPromise;
};

async function evictOldest(
  db: IDBPDatabase<TranslationCacheDB>,
  targetCount: number,
  skipKey?: string,
  maxUpdatedAt?: number,
): Promise<number> {
  if (targetCount <= 0) return 0;
  let tx: IDBPTransaction<TranslationCacheDB, [typeof STORE_NAME], "readwrite"> | undefined;
  try {
    tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index(UPDATED_AT_INDEX);
    const victims: string[] = [];

    // Unindexed v1 plain strings predate all v2 records; evict them first while any remain.
    if (mayHaveLegacy) {
      const [totalCount, indexedCount] = await Promise.all([store.count(), index.count()]);
      const legacyCount = totalCount - indexedCount;
      if (legacyCount <= 0) {
        mayHaveLegacy = false;
      } else {
        const legacyGoal = Math.min(targetCount, legacyCount);
        const maxSteps = Math.max(legacyGoal * 4, TRANSLATION_CACHE_PRUNE_BATCH);
        let steps = 0;
        for (let cursor = await store.openCursor(); cursor && victims.length < legacyGoal && steps < maxSteps; cursor = await cursor.continue()) {
          steps += 1;
          if (typeof cursor.value === "string" && cursor.key !== skipKey) {
            victims.push(cursor.key);
          }
        }
      }
    }

    if (victims.length < targetCount) {
      const range =
        maxUpdatedAt !== undefined && typeof IDBKeyRange !== "undefined"
          ? IDBKeyRange.upperBound(maxUpdatedAt, true)
          : undefined;
      let cursor = await index.openKeyCursor(range);
      while (cursor && victims.length < targetCount) {
        if (maxUpdatedAt !== undefined && cursor.key >= maxUpdatedAt) break;
        if (cursor.primaryKey !== skipKey) {
          victims.push(cursor.primaryKey);
        }
        if (victims.length < targetCount) {
          cursor = await cursor.continue();
        }
      }
    }

    if (victims.length > 0) {
      await Promise.all(victims.map((victim) => store.delete(victim)));
    }
    await tx.done;
    return victims.length;
  } catch (error) {
    await tx?.done.catch(() => undefined);
    throw error;
  }
}

function evictForQuota(db: IDBPDatabase<TranslationCacheDB>, skipKey: string): Promise<number> {
  // Coalesce concurrent quota-exceeded writes into a single eviction transaction.
  if (!quotaEvictPromise) {
    quotaEvictPromise = evictOldest(db, TRANSLATION_CACHE_PRUNE_BATCH, skipKey).finally(() => {
      quotaEvictPromise = null;
    });
  }
  return quotaEvictPromise;
}

async function runSoftPruneCheck(db: IDBPDatabase<TranslationCacheDB>, skipKey: string, generation: number): Promise<void> {
  if (pruneInFlight || generation !== clearGeneration) return;
  pruneInFlight = true;
  try {
    const now = Date.now();
    if (lastSoftPruneAt > 0 && now - lastSoftPruneAt < TRANSLATION_CACHE_SOFT_PRUNE_COOLDOWN_MS) {
      return;
    }

    const estimate =
      typeof navigator !== "undefined" && typeof navigator.storage?.estimate === "function"
        ? await navigator.storage.estimate().catch(() => undefined)
        : undefined;

    if (generation !== clearGeneration) return;

    let shouldPrune = false;
    if (typeof estimate?.usage === "number" && Number.isFinite(estimate.usage)) {
      shouldPrune = estimate.usage > getEffectiveStorageLimit(estimate.quota);
    } else {
      const count = await db.count(STORE_NAME);
      if (generation !== clearGeneration) return;
      shouldPrune = count > TRANSLATION_CACHE_FALLBACK_MAX_ENTRIES;
    }

    if (!shouldPrune) return;

    await evictOldest(db, TRANSLATION_CACHE_PRUNE_BATCH, skipKey, Date.now() - TRANSLATION_CACHE_RECENT_PROTECT_MS);
    if (generation === clearGeneration) {
      lastSoftPruneAt = Date.now();
    }
  } catch (error) {
    console.error("Failed to prune translation cache:", error);
  } finally {
    pruneInFlight = false;
  }
}

export const translationCache = {
  async get(key: string): Promise<string | null> {
    try {
      const db = await getDB();
      const value = await db.get(STORE_NAME, key);
      return unwrapValue(value);
    } catch {
      return null;
    }
  },

  // Batch read in ONE readonly transaction. `db.get()` opens a fresh
  // transaction per call, so the per-line cache prefill (1000+ lines on a
  // long subtitle) used to spin up 1000 transactions — a real chunk of the
  // "cache-hit re-run still feels slow" latency. All gets here are issued
  // synchronously before the first await, so idb keeps them on the same tx.
  // Result order matches `keys`; a missing entry is null; a tx-level failure
  // degrades to all-null (callers treat null as a cache miss → translate).
  async getMany(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      const db = await getDB();
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const values = await Promise.all(keys.map((k) => store.get(k)));
      await tx.done;
      return values.map(unwrapValue);
    } catch {
      return keys.map(() => null);
    }
  },

  async set(key: string, value: string): Promise<void> {
    const shouldCheck = writesUntilCheck <= 0;
    writesUntilCheck = shouldCheck ? TRANSLATION_CACHE_CHECK_INTERVAL - 1 : writesUntilCheck - 1;
    const generation = clearGeneration;
    const record: CacheRecord = { text: value, updatedAt: Date.now() };

    let db: IDBPDatabase<TranslationCacheDB>;
    try {
      db = await getDB();
    } catch (error) {
      console.error("Failed to set translation cache:", error);
      return;
    }

    try {
      await db.put(STORE_NAME, record, key);
    } catch (error) {
      if (isTranslationCacheQuotaError(error)) {
        try {
          const evicted = await evictForQuota(db, key);
          if (evicted > 0) {
            await db.put(STORE_NAME, record, key);
            if (generation === clearGeneration) lastSoftPruneAt = Date.now();
            return;
          }
        } catch (retryError) {
          if (!quotaWarned) {
            quotaWarned = true;
            console.warn("Translation cache storage quota exceeded; entry not cached:", retryError);
          }
          return;
        }
        if (!quotaWarned) {
          quotaWarned = true;
          console.warn("Translation cache storage quota exceeded; entry not cached:", error);
        }
        return;
      }
      console.error("Failed to set translation cache:", error);
      return;
    }

    if (shouldCheck) {
      await runSoftPruneCheck(db, key, generation);
    }
  },

  async delete(key: string): Promise<void> {
    try {
      const db = await getDB();
      await db.delete(STORE_NAME, key);
    } catch (error) {
      console.error("Failed to delete translation cache:", error);
    }
  },

  // Estimate the payload only. Browser storage estimates include history and unrelated site data.
  async estimateBytes(signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const db = await getDB();
    const encoder = new TextEncoder();
    const pageSize = 512;
    let range: IDBKeyRange | undefined;
    let bytes = 0;
    for (;;) {
      signal.throwIfAborted();
      // Pair keys and values in one snapshot per page, letting writes proceed between pages.
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const [keys, values] = await Promise.all([
        store.getAllKeys(range, pageSize),
        store.getAll(range, pageSize),
        tx.done,
      ]);
      signal.throwIfAborted();
      for (const [i, value] of values.entries()) {
        bytes += encoder.encode(keys[i]).byteLength;
        bytes += typeof value === "string" ? encoder.encode(value).byteLength : encoder.encode(value.text).byteLength + 8;
      }
      if (keys.length < pageSize) return bytes;
      range = IDBKeyRange.lowerBound(keys[keys.length - 1], true);
    }
  },

  async clear(): Promise<number> {
    clearGeneration += 1;
    writesUntilCheck = 0;
    lastSoftPruneAt = 0;
    quotaWarned = false;
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    try {
      const store = tx.objectStore(STORE_NAME);
      const count = await store.count();
      await store.clear();
      await tx.done;
      mayHaveLegacy = false;
      return count;
    } catch (error) {
      await tx.done.catch(() => undefined);
      throw error;
    }
  },

  async count(): Promise<number> {
    try {
      const db = await getDB();
      return await db.count(STORE_NAME);
    } catch {
      return 0;
    }
  },
};
