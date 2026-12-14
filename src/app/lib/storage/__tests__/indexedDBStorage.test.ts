import { afterEach, expect, it, vi } from "vitest";

// Mock the `idb` wrapper (same precedent as translationHistory.test.ts) so the
// REAL indexedDBStorage module runs against a hand-rolled fake engine below.
// No fake-indexeddb dependency: the operations production code uses are few.
//
// Fake fidelity — what it implements, with real-IDB semantics for those ops:
// - a readwrite tx works on a snapshot ("pending"); `tx.done` settling commits
//   it to the backing map, an aborted tx (a failed request) discards it. The
//   real engine auto-commits when the tx goes inactive; here commit is lazy —
//   triggered when production awaits/`catch`es `tx.done`, which production
//   always does last, so the observable outcome matches for this code shape.
// - put/get/count/getAllKeys/clear/delete on the tx snapshot; db-level
//   get/count/delete apply straight to committed state (single-op txs).
// - openCursor yields keys in ascending UTF-16 code-unit order (the IDB
//   string-key order, JS `<`), honouring an inclusive/exclusive lower bound.
//   The snapshot is taken at openCursor time; production only ever deletes
//   the cursor's current record, so snapshot-vs-live iteration is
//   indistinguishable for this loop.
// - cursor.delete() removes the current key from the tx; continue() advances.
// Fidelity limits (NOT modelled): real tx auto-commit scheduling and
// inactive-transaction errors, quota enforcement, multi-connection tx
// serialisation, and engine-specific error objects. Requests resolve on
// microtasks, matching the idb wrapper's promise resolution in a browser.
const { openDB } = vi.hoisted(() => ({ openDB: vi.fn() }));
vi.mock("idb", () => ({ openDB }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  openDB.mockReset();
});

// Only lowerBound() is used by production code.
class FakeKeyRange {
  constructor(
    readonly lower: string,
    readonly lowerOpen: boolean,
  ) {}
  static lowerBound(lower: string, open = false): FakeKeyRange {
    return new FakeKeyRange(lower, open);
  }
}

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
// Zero-padded keys sort lexicographically in numeric order.
const seq = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(4, "0")}`);

type RangeLike = { lower?: string; lowerOpen?: boolean } | undefined;

const createFakeIdb = (seedKeys: string[] = []) => {
  const committed = new Map<string, string>(seedKeys.map((k) => [k, `seed:${k}`]));
  const stats = { put: 0, count: 0, getAllKeys: 0, openCursor: 0, cursorDelete: 0 };
  let cursorError: Error | null = null;

  const makeTransaction = (storeName: string, mode: string) => {
    if (storeName !== "translation-cache") throw new Error(`unknown store ${storeName}`);
    const pending = new Map(committed);
    let abortError: Error | null = null;
    let settled = false;
    let resolveDone: () => void = () => {};
    let rejectDone: (error: unknown) => void = () => {};
    const donePromise = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    const settle = () => {
      if (settled) return;
      settled = true;
      if (abortError) {
        // Real IDB: a failed request aborts the tx; put + deletes roll back.
        rejectDone(abortError);
        return;
      }
      if (mode === "readwrite") {
        committed.clear();
        for (const [k, v] of pending) committed.set(k, v);
      }
      resolveDone();
    };
    const fail = (error: Error): never => {
      abortError ??= error;
      throw error;
    };
    const store = {
      put: async (value: string, key: string) => {
        stats.put += 1;
        pending.set(key, value);
        return key;
      },
      get: async (key: string) => pending.get(key),
      count: async () => {
        stats.count += 1;
        return pending.size;
      },
      getAllKeys: async () => {
        stats.getAllKeys += 1;
        return [...pending.keys()].sort(byKey);
      },
      clear: async () => {
        pending.clear();
      },
      delete: async (key: string) => {
        pending.delete(key);
      },
      openCursor: async (range?: RangeLike) => {
        stats.openCursor += 1;
        if (cursorError) fail(cursorError);
        const snapshot = [...pending.keys()]
          .sort(byKey)
          .filter(
            (k) =>
              range?.lower === undefined || (range.lowerOpen ? k > range.lower : k >= range.lower),
          );
        const makeCursor = (index: number): unknown => {
          if (index >= snapshot.length) return null;
          const key = snapshot[index];
          return {
            key,
            value: pending.get(key),
            delete: async () => {
              stats.cursorDelete += 1;
              pending.delete(key);
            },
            continue: async () => makeCursor(index + 1),
          };
        };
        return makeCursor(0);
      },
    };
    // Lazy thenable: production awaits tx.done (success) or catches it
    // (failure path) exactly once, which is the commit/abort point here.
    const done = {
      then: (
        onFulfilled?: ((value: void) => unknown) | null,
        onRejected?: ((reason: unknown) => unknown) | null,
      ) => {
        settle();
        return donePromise.then(onFulfilled ?? undefined, onRejected ?? undefined);
      },
      catch: (onRejected?: ((reason: unknown) => unknown) | null) => {
        settle();
        return donePromise.catch(onRejected ?? undefined);
      },
    };
    return { objectStore: () => store, done: done as unknown as Promise<void> };
  };

  const db = {
    transaction: (storeName: string, mode: string) => makeTransaction(storeName, mode),
    get: async (storeName: string, key: string) => {
      if (storeName !== "translation-cache") throw new Error(`unknown store ${storeName}`);
      return committed.get(key);
    },
    count: async (storeName: string) => {
      if (storeName !== "translation-cache") throw new Error(`unknown store ${storeName}`);
      return committed.size;
    },
    delete: async (storeName: string, key: string) => {
      if (storeName !== "translation-cache") throw new Error(`unknown store ${storeName}`);
      committed.delete(key);
    },
  };

  return {
    committed,
    stats,
    db,
    setCursorError: (error: Error | null) => {
      cursorError = error;
    },
    sortedKeys: () => [...committed.keys()].sort(byKey),
  };
};

// Fresh module instance per test (dbPromise is module state) backed by a fake
// pre-seeded with `seedKeys` — the seeded map stands in for pre-existing
// store contents; the trigger write below goes through the real module.
const loadWithFake = async (seedKeys: string[] = []) => {
  const fake = createFakeIdb(seedKeys);
  vi.stubGlobal("window", {});
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  openDB.mockResolvedValue(fake.db);
  const mod = await import("../indexedDBStorage");
  return { fake, translationCache: mod.translationCache };
};

const victimsOf = (fake: ReturnType<typeof createFakeIdb>, universe: string[]): string[] =>
  universe.filter((k) => !fake.committed.has(k)).sort(byKey);

it("plans no prune at or below the cap and a bounded batch past it", async () => {
  const { planTranslationCachePrune } = await import("../indexedDBStorage");
  expect(planTranslationCachePrune(0)).toBe(0);
  expect(planTranslationCachePrune(4999)).toBe(0);
  expect(planTranslationCachePrune(5000)).toBe(0);
  // One past the cap: prune a full batch, landing back under the cap.
  expect(planTranslationCachePrune(5001)).toBe(250);
  // A pre-existing oversized cache shrinks by at most one batch per write.
  expect(planTranslationCachePrune(5000 + 100_000)).toBe(250);
  // Same policy at small scale.
  expect(planTranslationCachePrune(9, 10, 3)).toBe(0);
  expect(planTranslationCachePrune(10, 10, 3)).toBe(0);
  expect(planTranslationCachePrune(11, 10, 3)).toBe(3);
  expect(planTranslationCachePrune(1000, 10, 3)).toBe(3);
  expect(planTranslationCachePrune(Number.NaN)).toBe(0);
});

it("recognises quota errors by name or legacy code, nothing else", async () => {
  const { isTranslationCacheQuotaError } = await import("../indexedDBStorage");
  expect(isTranslationCacheQuotaError({ name: "QuotaExceededError" })).toBe(true);
  expect(isTranslationCacheQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(true);
  expect(isTranslationCacheQuotaError({ code: 22 })).toBe(true);
  expect(isTranslationCacheQuotaError({ code: 1014 })).toBe(true);
  expect(isTranslationCacheQuotaError(new Error("boom"))).toBe(false);
  expect(isTranslationCacheQuotaError({ name: "AbortError", code: 20 })).toBe(false);
  expect(isTranslationCacheQuotaError(null)).toBe(false);
  expect(isTranslationCacheQuotaError("QuotaExceededError")).toBe(false);
});

// No window/indexedDB in this environment: the SSR contract of the real
// module is miss/empty results and a set() that never throws (pipeline
// callers use fire-and-forget `void cache.set(...)`).
it("degrades to miss/empty without throwing when IndexedDB is unavailable", async () => {
  expect(typeof window).toBe("undefined");
  const { translationCache } = await import("../indexedDBStorage");
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

  await expect(translationCache.set("k", "v")).resolves.toBeUndefined();
  await expect(translationCache.get("k")).resolves.toBeNull();
  await expect(translationCache.getMany(["a", "b"])).resolves.toEqual([null, null]);
  await expect(translationCache.count()).resolves.toBe(0);
  await expect(translationCache.clear()).resolves.toBe(0);
  expect(errorLog).toHaveBeenCalled();
});

it("over-cap insert evicts exactly the planned batch and never the just-written key, even when it sorts first", async () => {
  const seeded = seq("k", 5000); // k0000..k4999, at the cap
  const { fake, translationCache } = await loadWithFake(seeded);

  // RNG draw 0 => eviction starts at the smallest key ("a0000", the
  // just-written key itself): it must be skipped, and the next 250 deleted.
  await translationCache.set("a0000", "fresh", () => 0);

  expect(fake.committed.size).toBe(4751); // 5001 - 250 planned deletions
  expect(fake.stats.cursorDelete).toBe(250);
  expect(fake.committed.get("a0000")).toBe("fresh");
  expect(victimsOf(fake, [...seeded, "a0000"])).toEqual(seq("k", 250)); // k0000..k0249
  expect(fake.committed.has("k0250")).toBe(true);
});

it("under the cap a set() writes without opening a cursor or evicting", async () => {
  const { fake, translationCache } = await loadWithFake(["b", "a", "c"]);

  await translationCache.set("d", "v", () => 0.5);

  expect(fake.sortedKeys()).toEqual(["a", "b", "c", "d"]);
  expect(fake.stats.openCursor).toBe(0);
  expect(fake.stats.getAllKeys).toBe(0);
  expect(fake.stats.cursorDelete).toBe(0);
});

it("overwriting at the cap does not thrash: no eviction scan runs", async () => {
  const seeded = seq("k", 5000);
  const { fake, translationCache } = await loadWithFake(seeded);

  await translationCache.set("k2500", "updated", () => 0.5);

  expect(fake.committed.size).toBe(5000);
  expect(fake.committed.get("k2500")).toBe("updated");
  expect(fake.stats.openCursor).toBe(0);
  expect(fake.stats.cursorDelete).toBe(0);
  expect(victimsOf(fake, seeded)).toEqual([]);
});

// Real key-class mix at the cap. IDB order: t_* (second char "_") < th_* < ts_*.
const mixedSeed = (): string[] => [...seq("t_", 2500), ...seq("th_", 2000), ...seq("ts_", 500)];

it("eviction starts at the random key, not at the lexicographically first keys", async () => {
  const seeded = mixedSeed();
  const { fake, translationCache } = await loadWithFake(seeded);

  // 5001 keys after the put ("zz_new" sorts last); draw 0.5 => start index
  // 2500 => first th_* key. Victims are the 250 keys from there: th_0000..th_0249.
  await translationCache.set("zz_new", "v", () => 0.5);

  expect(fake.committed.size).toBe(4751);
  expect(fake.stats.cursorDelete).toBe(250);
  expect(fake.committed.get("zz_new")).toBe("v");
  expect(victimsOf(fake, [...seeded, "zz_new"])).toEqual(seq("th_", 250));
  // The old forward-cursor policy would have deleted t_0000..t_0249 instead.
  expect(fake.committed.has("t_0000")).toBe(true);
  expect(fake.committed.has("t_0249")).toBe(true);
  expect(fake.committed.has("th_0250")).toBe(true);
});

it("different random draws evict disjoint key classes", async () => {
  const seeded = mixedSeed();
  const runWithDraw = async (draw: () => number): Promise<string[]> => {
    const { fake, translationCache } = await loadWithFake(seeded);
    await translationCache.set("zz_new", "v", draw);
    return victimsOf(fake, [...seeded, "zz_new"]);
  };

  // floor(0.25 * 5001) = 1250 -> inside t_*; floor(0.75 * 5001) = 3750 -> th_*.
  const lowDrawVictims = await runWithDraw(() => 0.25);
  vi.resetModules();
  const highDrawVictims = await runWithDraw(() => 0.75);

  expect(lowDrawVictims).toEqual(seq("t_", 2500).slice(1250, 1500));
  expect(highDrawVictims).toEqual(seq("th_", 2000).slice(1250, 1500));
  expect(lowDrawVictims.every((k) => k.startsWith("t_"))).toBe(true);
  expect(highDrawVictims.every((k) => k.startsWith("th_"))).toBe(true);
  expect(lowDrawVictims.filter((k) => highDrawVictims.includes(k))).toEqual([]);
  expect(lowDrawVictims).not.toEqual(highDrawVictims);
});

it("wraps to the beginning once when the random start runs past the planned count", async () => {
  const seeded = mixedSeed();
  const { fake, translationCache } = await loadWithFake(seeded);

  // floor(0.999 * 5001) = 4995 -> ts_0495. From there: ts_0495..ts_0499 (5
  // deletions; zz_new is skipped as just-written), then wrap deletes
  // t_0000..t_0244 (245). Total exactly the planned 250.
  await translationCache.set("zz_new", "v", () => 0.999);

  expect(fake.committed.size).toBe(4751);
  expect(fake.stats.cursorDelete).toBe(250);
  expect(fake.stats.openCursor).toBe(2); // second pass only because wrap was needed
  expect(fake.committed.get("zz_new")).toBe("v");
  expect(fake.committed.has("ts_0494")).toBe(true);
  expect(fake.committed.has("ts_0495")).toBe(false);
  expect(fake.committed.has("t_0000")).toBe(false);
  expect(fake.committed.has("t_0244")).toBe(false);
  expect(fake.committed.has("t_0245")).toBe(true);
});

it("a cursor error still resolves set() and the aborted tx leaves the store unchanged", async () => {
  const seeded = seq("k", 5000);
  const { fake, translationCache } = await loadWithFake(seeded);
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  fake.setCursorError(new Error("cursor boom"));

  // Never-throw contract (pipeline callers fire-and-forget set()).
  await expect(translationCache.set("zz_new", "v", () => 0.5)).resolves.toBeUndefined();

  expect(errorLog).toHaveBeenCalled();
  // Per the fake's (and real IDB's) tx semantics: the failed cursor request
  // aborts the transaction, so the put rolls back with the prune — the entry
  // is simply not cached and no partial deletions are visible.
  expect(fake.committed.size).toBe(5000);
  expect(fake.committed.has("zz_new")).toBe(false);
  expect(victimsOf(fake, seeded)).toEqual([]);
});
