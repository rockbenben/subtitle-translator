import { abortableSleep, isAuthError } from "./retry";

export function checkRun(signal: AbortSignal): void {
  if (!signal.aborted) return;
  // A sibling can wake from its delay before the failing request unwinds.
  // Surface the provider's original credentials error in either order.
  if (isAuthError(signal.reason)) throw signal.reason;
  throw new Error("Translation aborted");
}

interface Schedule {
  signal: AbortSignal;
  count: number;
  concurrency?: number;
  delayMs: number;
  delayAfterLast?: boolean;
}

// Workers take the next index only when free. A run with N tasks retains
// at most concurrency worker promises, including during throttle waits.
export async function schedule(
  { signal, count, concurrency = 1, delayMs, delayAfterLast = false }: Schedule,
  execute: (index: number) => Promise<void | "cached">,
): Promise<void> {
  let next = 0;
  let finished = 0;
  async function worker() {
    while (next < count) {
      checkRun(signal);
      const result = await execute(next++);
      finished++;
      if (result !== "cached" && delayMs > 0 && (delayAfterLast || finished < count)) {
        await abortableSleep(delayMs, signal);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, worker));
  checkRun(signal);
}
