export type LocalModelListResult =
  | { status: "ready"; ids: string[] }
  | { status: "empty" | "auth" | "unavailable" };

export function getLocalModelListUrl(value?: string): string | undefined {
  try {
    const url = new URL(value?.trim() ?? "");
    // Browser-only feature: never probe a public host, LAN address or redirect.
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      !/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)) return undefined;

    const path = url.pathname.replace(/\/+$/, "");
    if (path && !/\/v1(?:\/(?:chat\/completions|completions))?$/.test(path)) return undefined;
    url.pathname = (path || "/v1").replace(/\/(?:chat\/)?completions$/, "") + "/models";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

export async function readLocalModels(value: string, apiKey: string | undefined, signal: AbortSignal): Promise<LocalModelListResult> {
  const url = getLocalModelListUrl(value);
  if (!url || signal.aborted) return { status: "unavailable" };
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 8000);
  try {
    const key = apiKey?.trim();
    const response = await fetch(url, {
      method: "GET",
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: request.signal,
    });
    if (!response.ok) {
      // We only need the status. Stop downloading any remaining error body.
      request.abort();
      return { status: response.status === 401 || response.status === 403 ? "auth" : "unavailable" };
    }
    const payload = await response.json() as { data?: unknown } | null;
    if (!Array.isArray(payload?.data)) return { status: "unavailable" };
    const ids = [...new Set(payload.data.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string" || !entry.id.trim()) return [];
      return [entry.id];
    }))];
    return ids.length ? { status: "ready", ids } : { status: "empty" };
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}
