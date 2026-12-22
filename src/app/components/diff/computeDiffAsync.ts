import { TaskRunner } from "@/app/lib/computation/runner";
import { WorkerUnavailableError } from "@/app/lib/computation/workerChannel";
import { shouldComputeInWorker } from "@/app/lib/largeTextPolicy";
import { abortedDiff, computeDiff, type DiffOptions, type DiffResult } from "./diffEngine";

const MAIN_THREAD_FALLBACK_TIMEOUT_MS = 600;
let workerDisabled = false;

// Each caller owns its cancellation. Closing a history preview must never
// cancel the comparison on another surface.
export async function computeDiffAsync(
  a: string, b: string, opts: DiffOptions, signal?: AbortSignal, force = false, owner?: TaskRunner,
): Promise<DiffResult> {
  signal?.throwIfAborted();
  const large = shouldComputeInWorker(a, b);
  if (typeof Worker !== "undefined" && (!workerDisabled || large || force)) {
    const runner = owner ?? new TaskRunner();
    try {
      return await runner.run("diff", { source: a, target: b, opts, force }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof WorkerUnavailableError)) return abortedDiff();
      if (!large) workerDisabled = true;
    } finally {
      if (!owner) runner.dispose();
    }
  }

  // Large comparisons require an explicit retry. Keep the UI deadline even then.
  if (large && !force) return abortedDiff();
  await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
  return computeDiff(a, b, {
    ...opts,
    timeoutMs: Math.min(opts.timeoutMs ?? Infinity, MAIN_THREAD_FALLBACK_TIMEOUT_MS),
    skipOversizedPairs: force,
  });
}
