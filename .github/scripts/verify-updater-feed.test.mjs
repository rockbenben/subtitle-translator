import assert from "node:assert/strict";
import test from "node:test";
import { selectDraft, verifyUpdaterFeed } from "./verify-updater-feed.mjs";

const options = { tag: "v3.0.3", repo: "rockbenben/example" };
function fixture() {
  const names = {
    "windows-x86_64": "Example_3.0.3_x64-setup.exe",
    "windows-x86_64-msi": "Example_3.0.3_x64.msi",
    "windows-aarch64": "Example_3.0.3_arm64_setup.exe",
    "windows-aarch64-msi": "Example_3.0.3_arm64.msi",
    "linux-x86_64-deb": "Example_3.0.3_amd64.deb",
    "linux-x86_64-rpm": "Example_3.0.3_x86_64.rpm",
    "darwin-x86_64": "Example_3.0.3_x64.app.tar.gz",
    "darwin-aarch64": "Example_3.0.3_aarch64.app.tar.gz",
    "linux-x86_64": "Example_3.0.3_amd64.AppImage",
  };
  const files = ["latest.json", "SubtitleTranslator_3.0.3_x64_portable.exe", "SubtitleTranslator_3.0.3_arm64_portable.exe", ...Object.values(names).flatMap(n => [n, n + ".sig"])];
  for (const arch of ["x86_64", "aarch64"]) {
    names["windows-" + arch + "-nsis"] = names["windows-" + arch];
  }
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
test("accepts only complete stable drafts with five signed platforms and both portable files", () => verify(fixture()));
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
  f = fixture(); f.release.assets = f.release.assets.filter(a => !a.name.endsWith("_x64_portable.exe"));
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

test("rejects partial Windows Arm64 uploads and x64 substitutions", () => {
  for (const suffix of ["", "-nsis", "-msi"]) {
    const f = fixture();
    delete f.feed.platforms["windows-aarch64" + suffix];
    assert.throws(() => verify(f), /Missing updater platform/);
    f.feed.platforms["windows-aarch64" + suffix] = f.feed.platforms["windows-x86_64" + suffix];
    assert.throws(() => verify(f), /architecture mismatch/);
  }
  for (const suffix of ["_portable.exe", "_setup.exe", "_setup.exe.sig", ".msi", ".msi.sig"]) {
    const f = fixture();
    f.release.assets = f.release.assets.filter(a => !a.name.endsWith("arm64" + suffix));
    assert.throws(() => verify(f), /portable|signed update/);
  }
});

test("requires NSIS and AppImage defaults and matches package types to platforms", () => {
  for (const [key, wrong] of [
    ["windows-aarch64", "windows-aarch64-msi"],
    ["linux-x86_64", "linux-x86_64-deb"],
    ["linux-x86_64-deb", "linux-x86_64-rpm"],
    ["windows-x86_64-deb", "linux-x86_64-deb"],
    ["linux-x86_64-rpm", "linux-x86_64"],
  ]) {
    const f = fixture();
    f.feed.platforms[key] = f.feed.platforms[wrong];
    assert.throws(() => verify(f), /installer type/);
  }
});
