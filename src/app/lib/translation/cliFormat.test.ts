import { describe, expect, it } from "vitest";
import { parseAssStylePreset } from "./cliFormat";
import { ASS_STYLE_PRESETS, buildAssHeader } from "./formats/subtitle";

describe("parseAssStylePreset", () => {
  it("falls back to the default preset when the flag is absent", () => {
    expect(parseAssStylePreset(undefined)).toBe(ASS_STYLE_PRESETS.default);
  });

  it("resolves every built-in preset", () => {
    for (const [key, style] of Object.entries(ASS_STYLE_PRESETS)) {
      expect(parseAssStylePreset(key)).toBe(style);
    }
  });

  it("rejects unknown and non-string values instead of falling back", () => {
    expect(parseAssStylePreset("bogus")).toBeUndefined();
    expect(parseAssStylePreset("toString")).toBeUndefined();
    expect(parseAssStylePreset(true)).toBeUndefined();
  });
});

describe("ASS style presets", () => {
  it("writes the selected preset into the generated style lines", () => {
    const header = buildAssHeader(ASS_STYLE_PRESETS.anime, "en", "zh");
    expect(header).toContain("Style: Default,Microsoft YaHei,64,");
    expect(header).toContain("Style: Secondary,Microsoft YaHei,46,");
    expect(header).toContain("&H009C4F1B");
  });

  it("keeps the default preset unchanged", () => {
    const header = buildAssHeader(ASS_STYLE_PRESETS.default, "en", "zh");
    expect(header).toContain("Style: Default,Microsoft YaHei,64,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,3,1,2,30,30,50,1");
  });
});
