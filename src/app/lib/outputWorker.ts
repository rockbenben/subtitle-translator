import { prepareOutput, type OutputTask } from "./outputTasks";

self.onmessage = async ({ data }: MessageEvent<{ input: OutputTask }>) => {
  try {
    self.postMessage({ ok: true, value: await prepareOutput(data.input) });
  } catch {
    self.postMessage({ ok: false });
  }
};
