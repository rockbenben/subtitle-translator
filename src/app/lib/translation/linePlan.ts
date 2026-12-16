import { generateCacheKey } from "./cache";
import type { PipelineCache } from "./pipeline";

export interface LineTask {
  index: number;
  raw?: string;
  saveFinal?: (value: string) => void;
  shared?: { request?: Promise<string> };
}

// One IDB request per line dominates large warm runs. Group consecutive
// unique inputs, retaining the per-text raw cache for edits within a block.
// No block is published until all its entries are known-good.
const BLOCK_SIZE = 128;

async function readFinals(cache: PipelineCache, texts: string[], suffix: string) {
  const values: string[] = [];
  const writers: LineTask["saveFinal"][] = [];
  const keys: string[] = [];
  for (let start = 0; start < texts.length; start += BLOCK_SIZE) {
    const block = texts.slice(start, start + BLOCK_SIZE);
    keys.push(generateCacheKey(JSON.stringify(block), suffix + "_glossaryBlockV1"));
  }
  const records = await cache.getMany(keys);
  keys.forEach((key, i) => {
    const start = i * BLOCK_SIZE;
    const size = Math.min(BLOCK_SIZE, texts.length - start);
    const record = records[i];
    if (record) {
      try {
        const rows: unknown = JSON.parse(record);
        if (Array.isArray(rows) && rows.length === size && rows.every(row => typeof row === "string" && row)) {
          for (let j = 0; j < size; j++) values[start + j] = rows[j];
          return;
        }
      } catch {
        // Malformed cache records fall back to the original provider responses.
      }
    }
    const rows = new Array<string>(size);
    let remaining = size;
    for (let j = 0; j < size; j++) {
      writers[start + j] = value => {
        if (rows[j] !== undefined) return;
        rows[j] = value;
        if (--remaining === 0) void cache.set(key, JSON.stringify(rows));
      };
    }
  });
  return { values, writers };
}

/**
 * A finished line is scoped to the same request as its raw response. Only
 * enable this layer for methods whose suffix already includes the glossary.
 * Callers with custom cleanup/validation must still run their current policy.
 */
export async function planLines(
  lines: string[],
  completed: readonly (string | undefined)[] | undefined,
  cache: PipelineCache | undefined,
  suffix: string,
  reuseFinal: boolean,
) {
  const results = new Array<string | undefined>(lines.length);
  const pending: LineTask[] = [];
  const slots = new Map<string, number>();
  for (let index = 0; index < lines.length; index++) {
    if (completed?.[index] !== undefined) {
      results[index] = completed[index];
      continue;
    }
    pending.push({ index });
    const text = lines[index];
    if (cache && !slots.has(text)) slots.set(text, slots.size);
  }
  if (!cache || !slots.size) return { results, pending };
  const texts = [...slots.keys()];
  const { values: finals, writers } = reuseFinal
    ? await readFinals(cache, texts, suffix)
    : { values: [], writers: [] };
  const missing = texts.filter((_, i) => !finals[i]).map(text => generateCacheKey(text, suffix));
  const raw = missing.length ? await cache.getMany(missing) : [];
  const responses: (string | null)[] = [];
  let cursor = 0;
  for (let i = 0; i < texts.length; i++) if (!finals[i]) responses[i] = raw[cursor++];
  const first: LineTask[] = [];
  const work = pending.filter(task => {
    const slot = slots.get(lines[task.index])!;
    if (finals[slot]) {
      results[task.index] = finals[slot]!;
      return false;
    }
    task.raw = responses[slot] ?? undefined;
    task.saveFinal = writers[slot];
    // Only repeated inputs need to retain a promise after a worker finishes.
    if (first[slot]) task.shared = first[slot].shared ??= {};
    else first[slot] = task;
    return true;
  });
  return { results, pending: work };
}
