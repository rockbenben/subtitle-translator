// IndexedDB storage utility for translation cache
import { openDB, type IDBPDatabase, type IDBPTransaction } from "idb";

const DB_NAME = "tools-by-ai";
const DB_VERSION = 1;
const STORE_NAME = "translation-cache";

// Count cap for the cache. Values stay plain strings (no wrapper/timestamps),
// so eviction picks keys by order — from a uniformly random start key (see
// set()), which spreads victims over the whole keyspace instead of always
// sacrificing the lexicographically first key class. Either way it only
// costs a future cache miss. 5,000 bounds growth for typical line-sized
// values; it caps the entry count, not bytes (one huge whole-document value
// can still be large).
export const TRANSLATION_CACHE_MAX_ENTRIES = 5000;
// Deletions per triggering set(): steady state is ~1 delete per insert past
// the cap, and a pre-existing oversized cache shrinks by at most this much
// per write instead of one giant transaction.
export const TRANSLATION_CACHE_PRUNE_BATCH = 250;

/**
 * How many entries set() should evict after a put that leaves `count` entries:
 * 0 at/below the cap; past it, enough to get back under the cap minus one
 * batch (so the next ~batch inserts do not re-trigger a scan), capped at one
 * batch per write.
 */
export const planTranslationCachePrune = (
  count: number,
  maxEntries: number = TRANSLATION_CACHE_MAX_ENTRIES,
  pruneBatch: number = TRANSLATION_CACHE_PRUNE_BATCH,
): number => {
  if (!Number.isFinite(count) || count <= maxEntries) return 0;
  const excessToTarget = count - (maxEntries - pruneBatch);
  return Math.min(Math.max(excessToTarget, 1), pruneBatch);
};

// Same quota shapes localStorageUtils recognises (standard 22 / Firefox 1014),
// via structural name/code checks so cross-realm IDB errors match too.
export const isTranslationCacheQuotaError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014;
};

interface TranslationCacheDB {
  "translation-cache": {
    key: string;
    value: string;
  };
}

let dbPromise: Promise<IDBPDatabase<TranslationCacheDB>> | null = null;

const getDB = (): Promise<IDBPDatabase<TranslationCacheDB>> => {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available in SSR"));
  }

  if (!dbPromise) {
    dbPromise = openDB<TranslationCacheDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      },
    }).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }

  return dbPromise;
};

export const translationCache = {
  async get(key: string): Promise<string | null> {
    try {
      const db = await getDB();
      const value = await db.get(STORE_NAME, key);
      return value ?? null;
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
      return values.map((v) => v ?? null);
    } catch {
      return keys.map(() => null);
    }
  },

  async set(
    key: string,
    value: string,
    // Injectable for tests; production callers omit it and get Math.random.
    random: () => number = Math.random,
  ): Promise<void> {
    // One readwrite transaction for put + count + prune: overlapping readwrite
    // transactions serialise, so concurrent fire-and-forget sets (pipeline
    // `void cache.set`) cannot race the count/prune. Still non-throwing —
    // pipeline callers fire-and-forget this and a rejection would be unhandled.
    let tx: IDBPTransaction<TranslationCacheDB, ["translation-cache"], "readwrite"> | undefined;
    try {
      const db = await getDB();
      tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      await store.put(value, key);
      const excess = planTranslationCachePrune(await store.count());
      if (excess > 0) {
        // Randomised-start eviction with one wrap-around. A forward cursor
        // from the store start would always sacrifice the same key class
        // first (every `t_*` before any `th_*`/`ts_*`, and within `t_*` the
        // %-encoded/digit-led short lines), collapsing that class's hit rate
        // once the cap binds. Choosing a uniformly random existing key as
        // the cursor's lower bound makes the deleted window a contiguous
        // run from a random position, so every key has the same chance of
        // being evicted. Bounded: pass 1 visits each key >= startKey once
        // and the optional wrap pass visits each key < startKey once (it
        // stops at startKey), so no key is visited twice, deletions stop at
        // `excess`, and the just-written key is skipped wherever visited.
        const keys = await store.getAllKeys();
        if (keys.length > 0) {
          const draw = random();
          const startIndex = Number.isFinite(draw)
            ? Math.min(keys.length - 1, Math.max(0, Math.floor(draw * keys.length)))
            : 0;
          const startKey = keys[startIndex];
          let deleted = 0;
          let cursor = await store.openCursor(IDBKeyRange.lowerBound(startKey));
          while (cursor && deleted < excess) {
            if (cursor.key !== key) {
              await cursor.delete();
              deleted += 1;
            }
            if (deleted < excess) {
              cursor = await cursor.continue();
            }
          }
          if (deleted < excess) {
            // Wrap pass, only when pass 1 ran out of keys before reaching
            // the plan: resume from the smallest key, stop at startKey.
            cursor = await store.openCursor();
            while (cursor && deleted < excess && cursor.key < startKey) {
              if (cursor.key !== key) {
                await cursor.delete();
                deleted += 1;
              }
              if (deleted < excess) {
                cursor = await cursor.continue();
              }
            }
          }
        }
      }
      await tx.done;
    } catch (error) {
      // Quota gets its own line so a full/private-mode profile is diagnosable
      // from logs; there is no user-visible surface here without caller
      // plumbing, and the entry simply becomes a miss on the next run.
      console.error(
        isTranslationCacheQuotaError(error)
          ? "Failed to set translation cache (storage quota exceeded; entry not cached):"
          : "Failed to set translation cache:",
        error,
      );
      // Observe tx.done so an aborted transaction is not an unhandled rejection.
      await tx?.done.catch(() => undefined);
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

  async clear(): Promise<number> {
    try {
      const db = await getDB();
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const count = await store.count();
      await store.clear();
      await tx.done;
      return count;
    } catch (error) {
      console.error("Failed to clear translation cache:", error);
      return 0;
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
