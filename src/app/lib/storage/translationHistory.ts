import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import SparkMD5 from "spark-md5";
import type { TranslationTiming } from "@/app/lib/translation/pipeline";

export type TranslationHistoryTool = "json" | "markdown" | "subtitle";
export type TranslationHistoryOutputId = string | number;

export interface TranslationHistoryEntry extends TranslationTiming {
  id: number;
  outputId?: TranslationHistoryOutputId;
  tool: TranslationHistoryTool;
  sourceHash: string;
  createdAt: number;
}

interface TranslationHistoryDB extends DBSchema {
  entries: {
    key: number;
    value: Omit<TranslationHistoryEntry, "id">;
    indexes: { tool: TranslationHistoryTool };
  };
  outputs: { key: TranslationHistoryOutputId; value: string | { text: string; references: number } };
}

type StoredHistoryEntry = TranslationHistoryDB["entries"]["value"];

let dbPromise: Promise<IDBPDatabase<TranslationHistoryDB>> | undefined;
type HistoryWrite = () => Promise<void>;
type SaveState = { pending: Set<Promise<void>>; failed: Set<HistoryWrite> };
const saveStates = new Map<TranslationHistoryTool, SaveState>();
const saveStatusListeners = new Set<() => void>();

export function getTranslationHistorySaveStatus(tool: TranslationHistoryTool) {
  const state = saveStates.get(tool);
  if (!state) return null;
  return state.pending.size ? "saving" : state.failed.size ? "unsaved" : "saved";
}

export function subscribeToTranslationHistorySaveStatus(listener: () => void) {
  saveStatusListeners.add(listener);
  return () => { saveStatusListeners.delete(listener); };
}

function notifySaveStatus() {
  for (const listener of saveStatusListeners) listener();
}

function saveHistory(tool: TranslationHistoryTool, writes: HistoryWrite[]) {
  const state = saveStates.get(tool) ?? { pending: new Set<Promise<void>>(), failed: new Set<HistoryWrite>() };
  const wasSaving = state.pending.size > 0;
  saveStates.set(tool, state);
  // Start each write immediately. Only the history drawer waits for the batch.
  for (const write of writes) {
    state.failed.delete(write);
    const pending = write().catch((error: unknown) => {
      state.failed.add(write);
      console.error("Failed to save translation history:", error);
    }).finally(() => {
      state.pending.delete(pending);
      if (!state.pending.size) notifySaveStatus();
    });
    state.pending.add(pending);
  }
  if (!wasSaving) notifySaveStatus();
}

export function retryTranslationHistorySave(tool: TranslationHistoryTool) {
  const state = saveStates.get(tool);
  if (state && !state.pending.size && state.failed.size) saveHistory(tool, [...state.failed]);
}

function getDB() {
  dbPromise ??= openDB<TranslationHistoryDB>("tools-by-ai-translation-history", 1, {
    upgrade(db) {
      db.createObjectStore("entries", { autoIncrement: true }).createIndex("tool", "tool");
      db.createObjectStore("outputs");
    },
    terminated() {
      dbPromise = undefined;
    },
  }).catch((error: unknown) => {
    dbPromise = undefined;
    throw error;
  });
  return dbPromise;
}

export async function listTranslationHistory(tool: TranslationHistoryTool) {
  await Promise.all(saveStates.get(tool)?.pending ?? []);
  const db = await getDB();
  const index = db.transaction("entries").store.index("tool");
  const entries: TranslationHistoryEntry[] = [];
  for (let cursor = await index.openCursor(tool, "prev"); cursor; cursor = await cursor.continue()) {
    entries.push({ ...cursor.value, id: cursor.primaryKey });
  }
  return entries.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

function outputText(output: TranslationHistoryDB["outputs"]["value"] | undefined) {
  return typeof output === "string" ? output : output?.text;
}

export async function readTranslationHistoryOutput(id: TranslationHistoryOutputId) {
  return outputText(await (await getDB()).get("outputs", id));
}

export async function readTranslationHistoryExport(entries: TranslationHistoryEntry[]) {
  const tx = (await getDB()).transaction("outputs");
  const ids = new Set(entries.map(({ id, outputId }) => outputId ?? id));
  const reads = [...ids].map(async (id) => {
    const text = outputText(await tx.store.get(id));
    if (text === undefined) throw new Error("Missing translation history output");
    return [id, text] as const;
  });
  const [results] = await Promise.all([Promise.all(reads), tx.done]);
  const translations = new Map(results);
  return entries.map((entry) => ({
    fileName: entry.fileName,
    sourceHash: entry.sourceHash,
    targetLanguage: entry.targetLanguage,
    provider: entry.provider,
    model: entry.model,
    elapsedMs: entry.elapsedMs,
    status: entry.status,
    createdAt: new Date(entry.createdAt).toISOString(),
    translation: translations.get(entry.outputId ?? entry.id),
  }));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseHistoryImport(tool: TranslationHistoryTool, text: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(data) || data.tool !== tool || !Array.isArray(data.records)) return null;

  const records: { entry: StoredHistoryEntry; translation: string }[] = [];
  for (const record of data.records as unknown[]) {
    if (!isObject(record)) return null;
    const { fileName, sourceHash, targetLanguage, provider, model, elapsedMs, status, createdAt, translation } = record;
    if (
      (fileName !== undefined && typeof fileName !== "string") ||
      typeof sourceHash !== "string" || typeof targetLanguage !== "string" || typeof provider !== "string" ||
      (model !== undefined && model !== null && typeof model !== "string") ||
      typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      (status !== "completed" && status !== "incomplete") ||
      typeof createdAt !== "string" || typeof translation !== "string"
    ) return null;
    const timestamp = Date.parse(createdAt);
    if (!Number.isFinite(timestamp)) return null;
    records.push({ entry: { tool, fileName, sourceHash, targetLanguage, provider, model, elapsedMs, status, createdAt: timestamp }, translation });
  }
  return records;
}

function historyMetadataKey(entry: StoredHistoryEntry): string {
  const { fileName, sourceHash, targetLanguage, provider, model, elapsedMs, status, createdAt } = entry;
  return JSON.stringify({ fileName, sourceHash, targetLanguage, provider, model, elapsedMs, status, createdAt });
}

function newHistoryOutputId(): string {
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}

export async function importTranslationHistory(tool: TranslationHistoryTool, text: string) {
  const records = parseHistoryImport(tool, text);
  if (!records) return null;
  if (!records.length) return { added: 0, skipped: 0 };

  // Compare and insert in one transaction so concurrent imports cannot both add the same record.
  const tx = (await getDB()).transaction(["entries", "outputs"], "readwrite");
  const entries = tx.objectStore("entries");
  const outputs = tx.objectStore("outputs");
  const insert = async () => {
    const index = entries.index("tool");
    const [existing, ids] = await Promise.all([index.getAll(tool), index.getAllKeys(tool)]);
    const candidates = new Map<string, TranslationHistoryOutputId[]>();
    existing.forEach((entry, i) => {
      const key = historyMetadataKey(entry);
      const related = candidates.get(key);
      const id = entry.outputId ?? ids[i];
      if (related) related.push(id);
      else candidates.set(key, [id]);
    });

    let added = 0;
    const seen = new Map<string, Set<string>>();
    for (const { entry, translation } of records) {
      const key = historyMetadataKey(entry);
      let texts = seen.get(key);
      if (!texts) {
        const matches = await Promise.all((candidates.get(key) ?? []).map((id) => outputs.get(id)));
        texts = new Set(matches.map(outputText).filter((value) => value !== undefined));
        seen.set(key, texts);
      }
      if (texts.has(translation)) continue;
      const outputId = newHistoryOutputId();
      await Promise.all([outputs.add(translation, outputId), entries.add({ ...entry, outputId })]);
      texts.add(translation);
      added++;
    }
    return { added, skipped: records.length - added };
  };
  const [result] = await Promise.all([insert().catch((error: unknown) => {
    try { tx.abort(); } catch { /* The transaction may have already aborted. */ }
    throw error;
  }), tx.done]);
  return result;
}

export async function removeTranslationHistoryEntry(id: number) {
  const tx = (await getDB()).transaction(["entries", "outputs"], "readwrite");
  const entries = tx.objectStore("entries");
  const outputs = tx.objectStore("outputs");
  const remove = async () => {
    const entry = await entries.get(id);
    if (!entry) return;
    const outputId = entry.outputId ?? id;
    const output = await outputs.get(outputId);
    await entries.delete(id);
    if (typeof output === "object" && output.references > 1) {
      await outputs.put({ ...output, references: output.references - 1 }, outputId);
    } else {
      await outputs.delete(outputId);
    }
  };
  await Promise.all([remove(), tx.done]);
}

export async function clearTranslationHistory(tool: TranslationHistoryTool) {
  await Promise.all(saveStates.get(tool)?.pending ?? []);
  const tx = (await getDB()).transaction(["entries", "outputs"], "readwrite");
  const entries = tx.objectStore("entries");
  const outputs = tx.objectStore("outputs");
  const clear = async () => {
    const index = entries.index("tool");
    const decrements = new Map<TranslationHistoryOutputId, number>();
    const deleteIds: number[] = [];
    for (let cursor = await index.openCursor(tool); cursor; cursor = await cursor.continue()) {
      const outputId = cursor.value.outputId ?? cursor.primaryKey;
      decrements.set(outputId, (decrements.get(outputId) ?? 0) + 1);
      deleteIds.push(cursor.primaryKey);
    }
    for (const id of deleteIds) {
      await entries.delete(id);
    }
    for (const [outputId, count] of decrements) {
      const output = await outputs.get(outputId);
      if (typeof output === "object" && output.references > count) {
        await outputs.put({ ...output, references: output.references - count }, outputId);
      } else {
        await outputs.delete(outputId);
      }
    }
  };
  await Promise.all([clear(), tx.done]);
  const state = saveStates.get(tool);
  if (state?.failed.size) {
    state.failed.clear();
    notifySaveStatus();
  }
}

/** Attach the workbench's assembled output to the timings already reported by the pipeline. */
export function createTranslationHistoryRecorder(tool: TranslationHistoryTool, source: string) {
  // Open the database while translation is in flight; cache replays never need a source hash.
  if (typeof indexedDB !== "undefined") void Promise.resolve().then(getDB).catch(() => undefined);
  let cachedSourceHash: string | undefined;
  return () => {
    const timings: TranslationTiming[] = [];
    return {
      onTiming(timing: TranslationTiming) {
        if (timing.usedService !== false && (timing.status === "completed" || timing.status === "incomplete")) timings.push(timing);
      },
      enqueue(output: string) {
        if (!timings.length) return;
        const recorded = timings.splice(0);
        const createdAt = Date.now();
        let outputId: string | undefined;
        saveHistory(tool, [async () => {
          const db = await getDB();
          const sourceHash = (cachedSourceHash ??= SparkMD5.hash(source));
          // Choose the output key before starting the transaction so every request
          // can be queued and submitted together, even on the last page task.
          outputId ??= newHistoryOutputId();
          const tx = db.transaction(["entries", "outputs"], "readwrite");
          const entries = tx.objectStore("entries");
          const outputs = tx.objectStore("outputs");
          const persisted = Promise.all([
            outputs.add({ text: output, references: recorded.length }, outputId),
            ...recorded.map((timing) => entries.add({ ...timing, tool, sourceHash, createdAt, outputId })),
            tx.done,
          ]);
          try {
            tx.commit?.();
          } catch {
            // The browser may already be committing. The transaction decides the result.
          }
          await persisted;
        }]);
      },
    };
  };
}
