import assert from "node:assert/strict";
import test from "node:test";
import { selectDraft, verifyUpdaterFeed } from "./verify-updater-feed.mjs";

const options = { tag: "v3.0.3", repo: "rockbenben/example", portable: "Portable.exe" };
function fixture() {
  const names = {
    "windows-x86_64": "Example_3.0.3_x64-setup.exe",
    "darwin-x86_64": "Example_3.0.3_x64.app.tar.gz",
    "darwin-aarch64": "Example_3.0.3_aarch64.app.tar.gz",
    "linux-x86_64": "Example_3.0.3_amd64.AppImage",
  };
  const files = ["latest.json", options.portable, ...Object.values(names).flatMap(n => [n, n + ".sig"])];
  return {
    release: { id: 1, tag_name: options.tag, draft: true, prerelease: false,
      name: "Handwritten title", body: "Handwritten release notes",
      assets: files.map((name, i) => ({ id: i + 1, name, state: "uploaded", size: 12 })) },
    feed: { version: "3.0.3", platforms: Object.fromEntries(Object.entries(names).map(([key, name]) =>
      [key, { url: "https://github.com/" + options.repo + "/releases/download/" + options.tag + "/" + name, signature: "signed" }])) },
  };
}
function verify({release, feed}) { verifyUpdaterFeed(release, feed, options); }

test("preserves an exact existing draft; published and ambiguous releases refuse", () => {
  const {release} = fixture();
  const before = JSON.stringify(release);
  assert.equal(selectDraft([release], options.tag), "1");
  assert.equal(JSON.stringify(release), before);
  assert.equal(selectDraft([], options.tag), "");
  assert.throws(() => selectDraft([{...release, draft: false}], options.tag), /published/);
  assert.throws(() => selectDraft([release, {...release, id: 2}], options.tag), /Ambiguous/);
});
test("accepts only complete stable drafts with all four signed updater assets and portable file", () => verify(fixture()));
test("rejects stale versions, a published release and missing platform", () => {
  let f = fixture(); f.feed.version = "3.0.2"; assert.throws(() => verify(f), /version/);
  f = fixture(); f.release.draft = false; assert.throws(() => verify(f), /published/);
  f = fixture(); delete f.feed.platforms["darwin-aarch64"]; assert.throws(() => verify(f), /darwin-aarch64/);
});
test("rejects wrong tag/repository URLs, asset placeholders and missing signatures", () => {
  let f = fixture(); f.feed.platforms["windows-x86_64"].url = f.feed.platforms["windows-x86_64"].url.replace(options.tag, "v3.0.2");
  assert.throws(() => verify(f), /points away/);
  f = fixture(); f.feed.platforms["windows-x86_64"].url = f.feed.platforms["windows-x86_64"].url.replace(options.repo, "owner/other");
  assert.throws(() => verify(f), /points away/);
  f = fixture(); f.release.assets.find(a => a.name.endsWith("setup.exe.sig")).size = 0;
  assert.throws(() => verify(f), /signed update/);
  f = fixture(); f.release.assets = f.release.assets.filter(a => a.name !== options.portable);
  assert.throws(() => verify(f), /portable/);
});

test("accepts the tauri-action asset API and rejects IDs from other releases or architectures", () => {
  const f = fixture();
  for (const e of Object.values(f.feed.platforms)) {
    const name = e.url.split("/").at(-1);
    e.url = "https://api.github.com/repos/" + options.repo + "/releases/assets/" + f.release.assets.find(a => a.name === name).id;
  }
  verify(f);
  const old = f.feed.platforms["darwin-aarch64"].url;
  f.feed.platforms["darwin-aarch64"].url = f.feed.platforms["darwin-x86_64"].url;
  assert.throws(() => verify(f), /architecture mismatch/);
  f.feed.platforms["darwin-aarch64"].url = old.replace(/\d+$/, "90000");
  assert.throws(() => verify(f), /Asset ID/);
});
