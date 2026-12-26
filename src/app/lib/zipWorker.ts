import { generateZip } from "./zipTask";

self.onmessage = async ({ data }: MessageEvent<{ input: Parameters<typeof generateZip> }>) => {
  try {
    self.postMessage({ ok: true, value: await generateZip(...data.input) });
  } catch {
    self.postMessage({ ok: false });
  }
};
