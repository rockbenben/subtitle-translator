import { afterEach, expect, it, vi } from "vitest";
import { prepareOfflinePages } from "./offlinePages";

afterEach(() => vi.unstubAllGlobals());

it("uses bundled translation pages without installing a service worker", async () => {
  vi.stubGlobal("location", { protocol: "https:", pathname: "/en/" });
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  vi.stubGlobal("navigator", { userAgent: "" });
  await expect(prepareOfflinePages("translation")).resolves.toBeUndefined();
});

it("still requires service worker support on the web", async () => {
  vi.stubGlobal("location", { protocol: "https:", pathname: "/en/" });
  vi.stubGlobal("window", {});
  vi.stubGlobal("navigator", { userAgent: "" });
  await expect(prepareOfflinePages("translation")).rejects.toThrow(/service worker/);
});
