import { loaders, type Input, type TaskName } from "./tasks";

self.onmessage = async ({ data }: MessageEvent<{ name: TaskName; regex?: boolean; input: Input<TaskName> }>) => {
  try {
    const task = await loaders[data.name]().catch(() => null);
    if (!task) return self.postMessage({ ok: false, unavailable: true });
    if (data.regex) self.postMessage({ started: true });
    self.postMessage({ ok: true, value: await task.run(data.input as never) });
  } catch {
    self.postMessage({ ok: false });
  }
};
