import { expect, it } from "vitest";
import { resolveBilingualFonts, sampleForLang, scriptOf } from "./subtitle";

// Marathi, Bhojpuri, Maithili, Nepali, Konkani and Sanskrit are written in
// Devanagari (see their native labels in languages-data.ts), like Hindi.
// They were missing from LANG_SCRIPT, so they fell back to "latin": paired
// with Chinese, resolveBilingualFonts saw YaHei covering "latin" and
// assigned Microsoft YaHei to the Devanagari line, which has no Devanagari
// glyphs — the exported bilingual ASS rendered as tofu boxes.
it("maps Devanagari-script languages to the devanagari script", () => {
  for (const lang of ["hi", "mr", "bho", "mai", "ne", "gom", "sa"]) {
    expect(scriptOf(lang)).toBe("devanagari");
  }
  expect(scriptOf("en")).toBe("latin");
});

it("does not assign a CJK font to a Devanagari line paired with Chinese", () => {
  expect(resolveBilingualFonts("mr", "zh", "")).toEqual({
    translation: "Microsoft YaHei",
    original: "Nirmala UI",
  });
  expect(resolveBilingualFonts("zh", "ne", "")).toEqual({
    translation: "Nirmala UI",
    original: "Microsoft YaHei",
  });
});

it("previews a Devanagari sample for Devanagari-script languages", () => {
  expect(sampleForLang("mr")).toBe(sampleForLang("hi"));
});
