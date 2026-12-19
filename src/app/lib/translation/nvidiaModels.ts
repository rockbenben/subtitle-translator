import { nvidia } from "./catalog";

// Also validate untrusted JSON at the server boundary. Never synthesize a
// default here: the browser has already resolved its saved preference.
export function nvidiaFields(model: string, effort: unknown) {
  const entry = nvidia.models.find((m) => m.value === model);
  const control = entry?.thinking;
  if (!control?.levels) return {};
  if ((effort === "none" && control.off === "disable") || control.levels.some((level) => level === effort)) {
    return { reasoning_effort: effort };
  }
  return {};
}
