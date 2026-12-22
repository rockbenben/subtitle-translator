import { contentBytes, prepareText } from "@/app/lib/output";
import { exceedsZipPartLimit, reserveZipName } from "@/app/lib/buildBatchZip";
import { downloadFile, splitFileName } from "@/app/utils";
import { createExportDestinationTracker } from "@/app/utils/exportDir";
import { buildBatchZip, shouldZip, ZIP_MAX_ESTIMATED_BYTES, type ZipEntry } from "./batchZip";

type SavePart<Entry> = { entries: Entry[]; name: string; size: number };
export type BatchArtifact = ZipEntry<string | Blob> & { file: File; lang: string; version: number; originalName: string };

export function batchArtifacts(file: File, lang: string, entries: ZipEntry[]): BatchArtifact[] {
  return entries.map((entry, version) => ({
    ...entry, file, lang, version, originalName: entry.name,
  }));
}

export function createBatchArchive() {
  const members = new WeakMap<File, Map<string, Map<number, BatchArtifact>>>();
  const remember = (entries: BatchArtifact[]) => {
    for (const entry of entries) {
      const languages = members.get(entry.file) ?? new Map<string, Map<number, BatchArtifact>>();
      const versions = languages.get(entry.lang) ?? new Map<number, BatchArtifact>();
      versions.set(entry.version, entry);
      languages.set(entry.lang, versions);
      members.set(entry.file, languages);
    }
  };
  const find = ({ file, lang, version }: BatchArtifact) => members.get(file)?.get(lang)?.get(version);
  const replace = (file: File, lang: string, entries: BatchArtifact[]) => {
    members.get(file)?.delete(lang);
    remember(entries);
  };
  const entries = (files: File[]) => files.flatMap((file) =>
    Array.from(members.get(file)?.values() ?? []).flatMap((versions) => Array.from(versions.values())),
  );
  // Unchanged translations retain their artifact identity. Keep receipts, not copies of the text.
  const destination = createExportDestinationTracker();
  const imported = new WeakSet<BatchArtifact>();
  type Receipts = {
    loose: WeakSet<BatchArtifact>;
    zip?: { count: number; members: WeakSet<BatchArtifact> };
    // Only repeated saves share the same selection array. A translation or selection change invalidates part numbers.
    retries: WeakMap<BatchArtifact[], SavePart<BatchArtifact>[]>;
  };
  const receipts = new Map<number, Receipts>();
  let last: { dir: number; zip: boolean } | undefined;
  const target = async (zip: boolean) => {
    const dir = await destination();
    const switched = !!last && (last.dir !== dir || last.zip !== zip);
    const saved: Receipts = receipts.get(dir) ?? { loose: last ? new WeakSet() : imported, retries: new WeakMap() };
    receipts.set(dir, saved);
    last = { dir, zip };
    const parts = { count: 0, members: new WeakSet<BatchArtifact>() };
    const record = (batch: BatchArtifact[]) => {
      // A split export may also contain standalone oversized files or a one-file tail.
      for (const copy of batch) {
        const entry = find(copy) ?? copy;
        if (batch.length === 1) saved.loose.add(entry);
        if (zip) parts.members.add(entry);
      }
      if (zip) {
        parts.count += batch.length;
        saved.zip = parts;
      }
    };
    const plan = (all: BatchArtifact[], updates: BatchArtifact[] = [], waiting: BatchArtifact[] = [], changed = false, stopped = false) => {
      const pending = new Set(waiting.map(find));
      if (!shouldZip(all.length, zip)) {
        return all.filter((entry) => !saved.loose.has(entry) && (switched || !pending.has(entry)));
      }
      if (stopped) return updates.filter((entry) => !pending.has(entry));
      const prior = saved.zip;
      if (prior?.count === all.length && all.every((entry) => prior.members.has(entry))) return [];
      // If the entire ZIP failed, keep updating its contents for the separate Save retry.
      if (!switched && !changed && (!updates.length || all.every((entry) => pending.has(entry)))) return [];
      return all;
    };
    return { switched, record, plan, zipRetries: zip ? saved.retries : undefined };
  };
  return { remember, replace, entries, find, target, imported };
}

export function createBatchNames() {
  const sources = new WeakMap<File, { stem: string; order: number; names: Map<string, string> }>();
  const stems = new Set<string>();
  const nextIndex = new Map<string, number>();
  const register = (files: File[]) => {
    // Claim literal names first, even if "movie (1)" follows two copies of "movie".
    const duplicates: { stem: string }[] = [];
    for (const file of files) {
      if (sources.has(file)) continue;
      const stem = splitFileName(file.name).nameWithoutExt;
      const source = { stem, order: stems.size + duplicates.length, names: new Map<string, string>() };
      sources.set(file, source);
      if (stems.has(stem.toLowerCase())) duplicates.push(source);
      else stems.add(stem.toLowerCase());
    }
    for (const source of duplicates) {
      const base = source.stem.replace(/ \([1-9]\d*\)$/, "");
      const key = base.toLowerCase();
      let index = nextIndex.get(key) ?? 1;
      while (stems.has(`${key} (${index})`)) index++;
      source.stem = `${base} (${index})`;
      stems.add(source.stem.toLowerCase());
      nextIndex.set(key, index + 1);
    }
  };
  // Export queues are recreated on resume. Keep reservations for the whole task.
  const used = new Set<string>();
  const reserve = ({ file, lang, version, originalName }: BatchArtifact) => {
    const { names } = sources.get(file)!;
    const key = JSON.stringify([lang, version, originalName]);
    const existing = names.get(key);
    if (existing !== undefined) return existing;
    const reserved = reserveZipName(originalName, used);
    names.set(key, reserved);
    return reserved;
  };
  return { register, reserve, sources };
}

export function createBatchExport<Entry extends ZipEntry<string | Blob> = ZipEntry>(
  zipPreferred: boolean,
  onError: (name: string) => void,
  isDisposed: () => boolean,
  reserveName: (entry: Entry, used: Set<string>) => string = (entry, used) => reserveZipName(entry.name, used),
  onSaved?: (entries: Entry[]) => void,
  { isCancelled, bounded = false }: { isCancelled?: () => boolean; bounded?: boolean } = {},
) {
  const names = new Set<string>();
  const pendingParts: SavePart<Entry>[] = [];
  let part: Entry[] = [];
  let bytes = 0;
  let failedBytes = 0;
  let partNumber = 0;
  let blocked = false;
  let interrupted = false;
  const sizes = new WeakMap<Entry, number>();

  const deferIfStopped = (delivery: SavePart<Entry>) => {
    if (isCancelled?.()) interrupted = true;
    if (!blocked && !interrupted) return false;
    pendingParts.push(delivery);
    return true;
  };

  const save = async (delivery: SavePart<Entry>) => {
    if (isDisposed()) return;
    const { entries, name, size } = delivery;
    if (bounded && pendingParts.length && failedBytes + size > ZIP_MAX_ESTIMATED_BYTES) blocked = true;
    if (deferIfStopped(delivery)) return;
    try {
      if (entries.length > 1) {
        const blob = await buildBatchZip(entries);
        if (isDisposed() || deferIfStopped(delivery)) return;
        await downloadFile(blob, name, "application/zip");
      } else {
        await downloadFile(entries[0].content, name, entries[0].mimeType);
      }
      onSaved?.(entries);
    } catch {
      failedBytes += size;
      pendingParts.push(delivery);
      onError(name);
    }
  };

  const replay = async (parts: SavePart<Entry>[]) => {
    let count = 0;
    for (const delivery of parts) {
      await save(delivery);
      count += delivery.entries.length;
    }
    return count;
  };

  const flush = async () => {
    const current = part;
    const size = bytes;
    part = [];
    bytes = 0;
    if (zipPreferred && current.length > 1) {
      partNumber++;
      const name = partNumber === 1 ? "translations.zip" : `translations.${partNumber}.zip`;
      await save({ entries: current, name, size });
    } else {
      for (const entry of current) await save({ entries: [entry], name: entry.name, size: sizes.get(entry)! });
    }
  };

  const add = async (entries: Entry[]) => {
    for (const entry of entries) {
      if (isDisposed()) return;
      const prepared = prepareText(entry.content, entry.mimeType);
      const content = prepared instanceof Promise ? await prepared : prepared;
      if (isDisposed()) return;
      const size = contentBytes(content);
      if (exceedsZipPartLimit(part.length, bytes + size, ZIP_MAX_ESTIMATED_BYTES)) {
        await flush();
      }
      const named = { ...entry, content, name: reserveName(entry, names) };
      sizes.set(named, size);
      if (size > ZIP_MAX_ESTIMATED_BYTES) {
        await save({ entries: [named], name: named.name, size });
        continue;
      }
      part.push(named);
      bytes += size;
    }
  };
  return {
    add, flush, replay, pendingParts,
    interrupted: () => interrupted,
    retryBufferFull: () => blocked || failedBytes >= ZIP_MAX_ESTIMATED_BYTES,
  };
}
