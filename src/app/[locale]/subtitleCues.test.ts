import { describe, expect, it } from "vitest";
import { buildReviewPairs, replaceReviewText } from "./subtitleCues";

describe("LRC review", () => {
  it.each([" ", "\t"])("pairs timestamps separated by %j and keeps both on edit", (gap) => {
    const source = "[ar:Artist]\n[00:01.00]" + gap + "[00:03.00] Hello";
    const target = "[ar:Artist]\n[00:01.00][00:03.00] Bonjour";
    const pairs = buildReviewPairs(source, "lrc", target, "lrc");
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ index: 2, src: "Hello", trg: "Bonjour" });
    expect(replaceReviewText(source, "lrc", new Map([[2, "Hi"]]))).toBe(source.replace("Hello", "Hi"));
  });

  it("does not merge lines with different second timestamps", () => {
    const source = "[00:01.00] [00:03.00] Hello";
    const target = "[00:01.00] [00:04.00] Bonjour";
    expect(buildReviewPairs(source, "lrc", target, "lrc")).toEqual([]);
  });
});
