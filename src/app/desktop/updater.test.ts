import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkForUpdates } from "./updater";

const { check } = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("./externalLink", () => ({ isTauri: async () => true }));

function fixture() {
  const download = vi.fn().mockResolvedValue(undefined);
  const install = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  check.mockResolvedValue({ version: "3.4.0", currentVersion: "3.3.0", download, install, close });
  return { download, install, close };
}

beforeEach(() => check.mockReset());

describe("update resource lifetime", () => {
  it("does not predownload and releases skipped or cancelled updates exactly once", async () => {
    const f = fixture();
    const result = await checkForUpdates();
    expect(result.hasUpdate).toBe(true);
    expect(f.download).not.toHaveBeenCalled();
    await result.update!.close();
    await result.update!.close();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.install).not.toHaveBeenCalled();
  });
  it("closes the native resource after a confirmed installation", async () => {
    const f = fixture();
    const result = await checkForUpdates();
    await result.update!.downloadAndInstall();
    await result.update!.close();
    expect(f.download).toHaveBeenCalledTimes(1);
    expect(f.install).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it("releases resources on a download failure without invoking installation", async () => {
    const f = fixture();
    f.download.mockRejectedValueOnce(new Error("network error"));
    const result = await checkForUpdates();
    await expect(result.update!.downloadAndInstall()).rejects.toThrow("network error");
    expect(f.install).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it("releases resources on an installation failure", async () => {
    const f = fixture();
    f.install.mockRejectedValueOnce(new Error("installer error"));
    const result = await checkForUpdates();
    await expect(result.update!.downloadAndInstall()).rejects.toThrow("installer error");
    expect(f.close).toHaveBeenCalledTimes(1);
  });
});
