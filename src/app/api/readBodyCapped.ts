import type { NextRequest } from "next/server";

export type CappedBody = { kind: "ok"; text: string } | { kind: "too-large" } | { kind: "read-error" };

export const DRAIN_ALLOWANCE_BYTES = 8 * 1024 * 1024;

/**
 * Read a request body under a hard byte ceiling instead of buffering blindly via
 * `req.json()`. A declared `Content-Length` over `limit` is rejected upfront;
 * otherwise the stream is consumed chunk by chunk. Once `total` crosses
 * `limit`, chunks are discarded (so memory stays bounded) while draining to
 * end-of-body up to `limit + DRAIN_ALLOWANCE_BYTES`, preventing a socket RST
 * from clobbering the 413 response on in-flight chunked uploads.
 */
export async function readBodyCapped(req: NextRequest, limit: number): Promise<CappedBody> {
  const rawLength = req.headers.get("content-length");
  if (rawLength !== null && rawLength.trim() !== "") {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > limit) {
      return { kind: "too-large" };
    }
  }

  if (!req.body) {
    const text = await req.text().catch(() => undefined);
    if (text === undefined) return { kind: "read-error" };
    return new TextEncoder().encode(text).byteLength > limit ? { kind: "too-large" } : { kind: "ok", text };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  let tooLarge = false;
  const drainCeiling = limit + DRAIN_ALLOWANCE_BYTES;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (tooLarge || total > limit) {
        tooLarge = true;
        if (total > drainCeiling) {
          await reader.cancel().catch(() => undefined);
          return { kind: "too-large" };
        }
        continue;
      }
      chunks.push(value);
    }
  } catch {
    // Failures after crossing the limit still surface as too-large rather than read-error.
    return tooLarge ? { kind: "too-large" } : { kind: "read-error" };
  } finally {
    // Only releases the reader this call acquired; an external lock throws in getReader()
    // before assignment, leaving reader undefined.
    reader?.releaseLock();
  }

  if (tooLarge) return { kind: "too-large" };

  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "ok", text: new TextDecoder().decode(buf) };
}
