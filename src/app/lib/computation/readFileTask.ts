import { decodeFileBytes } from "@/app/utils/encoding";
import { normalizeNewlines } from "@/app/utils/textUtils";

export interface ReadOptions {
  /** "utf8" preserves File.text() semantics for formats that require UTF-8. */
  mode?: "auto" | "utf8";
  encoding?: string;
  fatal?: boolean;
  normalize?: boolean;
}

type Request = ReadOptions & { file: File };

export async function run({ file, mode, encoding, fatal = true, normalize }: Request) {
  let stage: "read" | "decode" = "read";
  try {
    let text: string;
    if (mode === "utf8") {
      text = await file.text();
    } else {
      const bytes = await file.arrayBuffer();
      stage = "decode";
      text = encoding ? new TextDecoder(encoding, { fatal }).decode(bytes) : await decodeFileBytes(bytes);
    }
    return { text: normalize ? normalizeNewlines(text) : text };
  } catch (error) {
    // Only a successful byte read can be retried with a different encoding.
    return { stage, error: error instanceof Error ? error.message : String(error) };
  }
}
