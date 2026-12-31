import type { ModelZipTask } from "./archiveClient";
import { exportModels, importModels, syncRelease } from "./archive";

self.onmessage = async ({ data }: MessageEvent<ModelZipTask>) => {
  try {
    await syncRelease();
    const { signal } = new AbortController();
    const value = data.name === "exportModels"
      ? await exportModels(signal, data.input.mirror)
      : await importModels(data.input.archive, signal);
    self.postMessage({ ok: true, value });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : undefined });
  }
};
