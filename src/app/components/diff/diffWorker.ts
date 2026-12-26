import { computeDiff, type DiffOptions } from "./diffEngine";

export function run({ source, target, opts, force }: { source: string; target: string; opts: DiffOptions; force: boolean }) {
  return computeDiff(source, target, opts, force);
}
