import type JSZip from "jszip";

export type ModelFile = { size: number } & (
  | { sha256: string; gitBlob?: never }
  | { gitBlob: string; sha256?: never }
);

export function mirrorRoot(input: string, fallback: string) {
  if (!input.trim()) return fallback;
  const url = new URL(input.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) throw new Error("Invalid model mirror");
  return url.origin + url.pathname.replace(/\/*$/, "/");
}

export class ModelIntegrityError extends Error {}

export async function verifyFile(file: string, bytes: ArrayBuffer, expected: ModelFile) {
  if (bytes.byteLength !== expected.size) throw new ModelIntegrityError(file + " size mismatch");
  // GitHub identifies a blob by hashing the Git object header and its exact bytes.
  const digest = expected.gitBlob
    ? await crypto.subtle.digest("SHA-1", await new Blob(["blob " + bytes.byteLength + "\0", bytes]).arrayBuffer())
    : await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== (expected.sha256 ?? expected.gitBlob)) throw new ModelIntegrityError(file + " checksum mismatch");
  return bytes;
}

export async function fetchFile(root: string, file: string, size: number, signal: AbortSignal, progress: (bytes: number) => void) {
  const response = await fetch(root + file, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
  if (!response.ok || !response.body) throw new Error(file + " HTTP " + response.status);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw new Error(file + " exceeds expected size");
    }
    bytes.set(value, offset);
    offset += value.length;
    progress(offset);
  }
  if (offset !== size) throw new Error(file + " incomplete");
  return bytes.buffer;
}

// JSZip's public internalStream API is missing from its JSZipObject declarations.
type StreamEntry = JSZip.JSZipObject & {
  internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
};

export function readEntry(entry: JSZip.JSZipObject, size: number, signal: AbortSignal, exact = true) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const bytes = new Uint8Array(size);
    let offset = 0;
    const stream = (entry as StreamEntry).internalStream("uint8array");
    stream.on("data", chunk => {
      if (signal.aborted || offset + chunk.length > size) {
        stream.pause();
        reject(signal.reason ?? new Error(entry.name + " exceeds expected size"));
        return;
      }
      bytes.set(chunk, offset);
      offset += chunk.length;
    }).on("error", reject).on("end", () => {
      if (exact && offset !== size) reject(new Error(entry.name + " size mismatch"));
      else resolve(exact ? bytes.buffer : bytes.buffer.slice(0, offset));
    }).resume();
  });
}
