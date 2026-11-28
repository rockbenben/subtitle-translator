import { afterEach, expect, it, vi } from "vitest";
import type { TranslationTiming } from "@/app/lib/translation/pipeline";
import type { TranslationHistoryEntry } from "../translationHistory";

const { openDB } = vi.hoisted(() => ({ openDB: vi.fn() }));
vi.mock("idb", () => ({ openDB }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  openDB.mockReset();
});

const timing: TranslationTiming = {
  fileName: "strings.json", targetLanguage: "zh", provider: "Test", elapsedMs: 42, status: "completed",
};

it("prepares history early and submits complete transactions without waiting for idle or earlier writes", async () => {
  vi.stubGlobal("indexedDB", {});
  const idle = vi.fn();
  vi.stubGlobal("requestIdleCallback", idle);
  const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const transactions = writes.map(({ promise: done }) => {
    const entries = { add: vi.fn<(entry: unknown) => Promise<number>>().mockResolvedValue(1) };
    const outputs = { add: vi.fn<(content: unknown, key: string) => Promise<string>>().mockResolvedValue("output") };
    const commit = vi.fn(() => {
      expect(outputs.add).toHaveBeenCalledOnce();
      expect(entries.add).toHaveBeenCalled();
    });
    return {
      entries,
      outputs,
      commit,
      done,
      objectStore: (store: "entries" | "outputs") => store === "entries" ? entries : outputs,
    };
  });
  const openCursor = vi.fn(async () => null);
  const readTransaction = { store: { index: () => ({ openCursor }) } };
  const transaction = vi.fn()
    .mockReturnValueOnce(transactions[0])
    .mockReturnValueOnce(transactions[1])
    .mockReturnValue(readTransaction);
  openDB.mockResolvedValue({ transaction });
  const { createTranslationHistoryRecorder, listTranslationHistory, getTranslationHistorySaveStatus, subscribeToTranslationHistorySaveStatus } = await import("../translationHistory");
  const statusChanges = vi.fn(() => getTranslationHistorySaveStatus("json"));
  const unsubscribe = subscribeToTranslationHistorySaveStatus(statusChanges);
  const hash = vi.spyOn((await import("spark-md5")).default, "hash");
  const capture = createTranslationHistoryRecorder("json", '{"greeting":"Hello"}');
  await vi.waitFor(() => expect(openDB).toHaveBeenCalledOnce());
  expect(transaction).not.toHaveBeenCalled();

  const cached = capture();
  cached.onTiming({ ...timing, usedService: false });
  cached.enqueue("cached output");
  expect(hash).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
  expect(getTranslationHistorySaveStatus("json")).toBeNull();
  const first = capture();
  first.onTiming(timing);
  first.onTiming({ ...timing, targetLanguage: "ja" });
  first.enqueue("merged output");
  const second = capture();
  second.onTiming(timing);
  second.enqueue("next output");
  expect(getTranslationHistorySaveStatus("json")).toBe("saving");
  expect(getTranslationHistorySaveStatus("markdown")).toBeNull();

  await vi.waitFor(() => {
    for (const tx of transactions) expect(tx.commit).toHaveBeenCalledOnce();
  });
  expect(idle).not.toHaveBeenCalled();
  expect(hash).toHaveBeenCalledExactlyOnceWith('{"greeting":"Hello"}');
  const [merged] = transactions;
  const [payload, outputId] = merged.outputs.add.mock.calls[0];
  expect(payload).toEqual({ text: "merged output", references: 2 });
  expect(merged.entries.add.mock.calls).toEqual([
    [expect.objectContaining({ outputId, targetLanguage: "zh" })],
    [expect.objectContaining({ outputId, targetLanguage: "ja" })],
  ]);

  const listing = listTranslationHistory("json");
  writes[1].resolve();
  await writes[1].promise;
  expect(getTranslationHistorySaveStatus("json")).toBe("saving");
  expect(openCursor).not.toHaveBeenCalled();
  writes[0].resolve();
  await expect(listing).resolves.toEqual([]);
  expect(getTranslationHistorySaveStatus("json")).toBe("saved");
  expect(statusChanges.mock.results.map(({ value }) => value)).toEqual(["saving", "saved"]);
  expect(openCursor).toHaveBeenCalledWith("json", "prev");
  unsubscribe();
});

it("keeps all failed batch writes after a later success and retries only the failures", async () => {
  vi.stubGlobal("indexedDB", {});
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const [first, second, third, firstRetry, thirdRetry] = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
  const entries = { add: vi.fn().mockResolvedValue(1) };
  const outputs = { add: vi.fn().mockResolvedValue("output") };
  const commit = vi.fn();
  const objectStore = (store: "entries" | "outputs") => store === "entries" ? entries : outputs;
  const transaction = vi.fn();
  for (const { promise } of [first, second, third, firstRetry, thirdRetry]) {
    transaction.mockReturnValueOnce({ done: promise, commit, objectStore });
  }
  openDB.mockResolvedValue({ transaction });
  const { createTranslationHistoryRecorder, getTranslationHistorySaveStatus, retryTranslationHistorySave } = await import("../translationHistory");
  const capture = createTranslationHistoryRecorder("json", "source");
  for (const output of ["first output", "second output", "third output"]) {
    const history = capture();
    history.onTiming({ ...timing, fileName: output });
    history.enqueue(output);
  }
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(3));
  expect(getTranslationHistorySaveStatus("json")).toBe("saving");
  first.reject(new Error("first aborted"));
  third.reject(new Error("third aborted"));
  await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(2));
  expect(getTranslationHistorySaveStatus("json")).toBe("saving");
  second.resolve();
  await vi.waitFor(() => expect(getTranslationHistorySaveStatus("json")).toBe("unsaved"));

  const cacheReplay = capture();
  cacheReplay.onTiming({ ...timing, usedService: false });
  cacheReplay.enqueue("cache replay");
  expect(getTranslationHistorySaveStatus("json")).toBe("unsaved");
  expect(transaction).toHaveBeenCalledTimes(3);

  retryTranslationHistorySave("json");
  expect(getTranslationHistorySaveStatus("json")).toBe("saving");
  retryTranslationHistorySave("json");
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(5));
  expect(outputs.add.mock.calls.slice(3)).toEqual([outputs.add.mock.calls[0], outputs.add.mock.calls[2]]);
  expect(entries.add.mock.calls.slice(3)).toEqual([entries.add.mock.calls[0], entries.add.mock.calls[2]]);
  firstRetry.resolve();
  thirdRetry.resolve();
  await vi.waitFor(() => expect(getTranslationHistorySaveStatus("json")).toBe("saved"));
  retryTranslationHistorySave("json");
  expect(transaction).toHaveBeenCalledTimes(5);
});

it("exports shared and legacy translations with their timing and model", async () => {
  const get = vi.fn(async (id: string | number) => id === 1 ? "Legacy text" : { text: "Shared translated text", references: 2 });
  openDB.mockResolvedValue({ transaction: () => ({ store: { get } }) });
  const { readTranslationHistoryExport } = await import("../translationHistory");
  const common = { ...timing, tool: "json" as const, model: "model", sourceHash: "source", createdAt: 0 };
  const records = await readTranslationHistoryExport([
    { ...common, id: 1 },
    { ...common, id: 2, outputId: "shared" },
    { ...common, id: 3, outputId: "shared", targetLanguage: "ja" },
  ]);
  expect(get.mock.calls).toEqual([[1], ["shared"]]);
  expect(records).toEqual([
    expect.objectContaining({ translation: "Legacy text", model: "model", elapsedMs: 42, createdAt: "1970-01-01T00:00:00.000Z" }),
    expect.objectContaining({ translation: "Shared translated text", targetLanguage: "zh" }),
    expect.objectContaining({ translation: "Shared translated text", targetLanguage: "ja" }),
  ]);
});

it("merges imported records once and preserves distinct translations and runs", async () => {
  const { importTranslationHistory } = await import("../translationHistory");
  const nativeEntry: Omit<TranslationHistoryEntry, "id"> = {
    ...timing, tool: "json", model: null, sourceHash: "source", createdAt: 0,
  };
  const storedEntries = [nativeEntry];
  const storedOutputs = new Map<string | number, string>([[1, "Existing translation"]]);
  const entries = {
    index: () => ({
      getAll: async () => [...storedEntries],
      getAllKeys: async () => storedEntries.map((_, i) => i + 1),
    }),
    add: async (entry: typeof nativeEntry) => storedEntries.push(entry),
  };
  const outputs = {
    get: async (id: string | number) => storedOutputs.get(id),
    add: async (text: string, id: string | number) => { storedOutputs.set(id, text); },
  };
  const transaction = vi.fn(() => ({
    objectStore: (store: "entries" | "outputs") => store === "entries" ? entries : outputs,
    done: Promise.resolve(),
  }));
  openDB.mockResolvedValue({ transaction });
  const existing = { ...nativeEntry, createdAt: new Date(0).toISOString(), translation: "Existing translation" };
  const alternative = { ...existing, translation: "Different translation" };
  const laterRun = { ...existing, createdAt: new Date(1000).toISOString() };
  const archive = JSON.stringify({ tool: "json", records: [existing, alternative, alternative, laterRun] });

  await expect(importTranslationHistory("json", archive)).resolves.toEqual({ added: 2, skipped: 2 });
  await expect(importTranslationHistory("json", archive)).resolves.toEqual({ added: 0, skipped: 4 });
  expect(transaction).toHaveBeenCalledWith(["entries", "outputs"], "readwrite");
  expect([...storedOutputs.values()]).toEqual(["Existing translation", "Different translation", "Existing translation"]);
  expect(storedEntries.map(({ model, createdAt }) => ({ model, createdAt }))).toEqual([
    { model: null, createdAt: 0 },
    { model: null, createdAt: 0 },
    { model: null, createdAt: 1000 },
  ]);
});

it("validates the entire file and its tool before writing any records", async () => {
  const { importTranslationHistory } = await import("../translationHistory");
  const record = { ...timing, sourceHash: "source", createdAt: new Date(0).toISOString(), translation: "text" };
  const malformed = JSON.stringify({ tool: "json", records: [record, { ...record, elapsedMs: -1 }] });
  const otherTool = JSON.stringify({ tool: "subtitle", records: [record] });

  await expect(importTranslationHistory("json", malformed)).resolves.toBeNull();
  await expect(importTranslationHistory("json", otherTool)).resolves.toBeNull();
  await expect(importTranslationHistory("json", "{")).resolves.toBeNull();
  expect(openDB).not.toHaveBeenCalled();
});

it("clears all history for one tool while releasing shared and legacy outputs and keeping other tools intact", async () => {
  const { clearTranslationHistory } = await import("../translationHistory");
  const storedEntries = new Map<number, Omit<TranslationHistoryEntry, "id">>([
    [1, { ...timing, tool: "json", sourceHash: "a", createdAt: 1 }],
    [2, { ...timing, tool: "json", sourceHash: "b", createdAt: 2, outputId: "shared-json" }],
    [3, { ...timing, tool: "json", targetLanguage: "ja", sourceHash: "b", createdAt: 2, outputId: "shared-json" }],
    [4, { ...timing, tool: "json", sourceHash: "c", createdAt: 3, outputId: "cross-tool" }],
    [5, { ...timing, tool: "markdown", sourceHash: "c", createdAt: 3, outputId: "cross-tool" }],
  ]);
  const storedOutputs = new Map<string | number, string | { text: string; references: number }>([
    [1, "Legacy JSON"],
    ["shared-json", { text: "Shared JSON", references: 2 }],
    ["cross-tool", { text: "Shared across tools", references: 2 }],
  ]);
  const entries = {
    index: () => ({
      openCursor: async (tool: string) => {
        const matches = [...storedEntries.entries()].filter(([, value]) => value.tool === tool);
        let idx = 0;
        const makeCursor = () => (idx < matches.length ? {
          primaryKey: matches[idx][0],
          value: matches[idx][1],
          continue: async () => {
            idx++;
            return makeCursor();
          },
        } : null);
        return makeCursor();
      },
    }),
    delete: async (id: number) => { storedEntries.delete(id); },
  };
  const outputs = {
    get: async (id: string | number) => storedOutputs.get(id),
    put: async (value: { text: string; references: number }, id: string | number) => { storedOutputs.set(id, value); },
    delete: async (id: string | number) => { storedOutputs.delete(id); },
  };
  openDB.mockResolvedValue({
    transaction: () => ({
      objectStore: (store: "entries" | "outputs") => store === "entries" ? entries : outputs,
      done: Promise.resolve(),
    }),
  });

  await clearTranslationHistory("json");
  expect([...storedEntries.keys()]).toEqual([5]);
  expect(storedOutputs.has(1)).toBe(false);
  expect(storedOutputs.has("shared-json")).toBe(false);
  expect(storedOutputs.get("cross-tool")).toEqual({ text: "Shared across tools", references: 1 });
});
