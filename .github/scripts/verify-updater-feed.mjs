import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const windowsArchitectures = { x86_64: "x64", aarch64: "arm64" };
const requiredPlatforms = [
  ...Object.keys(windowsArchitectures).flatMap(arch =>
    ["", "-nsis", "-msi"].map(suffix => "windows-" + arch + suffix)),
  "darwin-x86_64", "darwin-aarch64", "linux-x86_64",
];
const bundles = {
  windows: { default: "nsis", nsis: /(?:[-_]setup\.exe|\.nsis\.zip)$/i, msi: /\.msi(?:\.zip)?$/i },
  darwin: { default: "app", app: /\.app\.tar\.gz$/i },
  linux: { default: "appimage", appimage: /\.AppImage(?:\.tar\.gz)?$/i, deb: /\.deb$/i, rpm: /\.rpm$/i },
};
const requireValue = (condition, error) => { if (!condition) throw new Error(error); };

// A user-authored draft is reused without changing its name, notes or metadata.
export function selectDraft(releases, tag) {
  requireValue(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag), "Invalid stable tag");
  const matches = releases.filter(release => release.tag_name === tag);
  requireValue(matches.length <= 1, "Ambiguous release tag");
  if (!matches.length) return "";
  const release = matches[0];
  requireValue(release.draft === true && release.prerelease === false, "Refusing to modify a published or prerelease tag");
  requireValue(Number.isSafeInteger(release.id) && release.id > 0, "Invalid draft ID");
  return String(release.id);
}

export function verifyUpdaterFeed(release, feed, { tag, repo }) {
  requireValue(selectDraft([release], tag), "Expected exact stable draft");
  requireValue(feed.version === tag.slice(1), "Updater version differs from release tag");
  const assets = new Map(release.assets.map(asset => [asset.name, asset]));
  const uploaded = name => assets.get(name)?.state === "uploaded" && assets.get(name)?.size > 0;
  requireValue(uploaded("latest.json"), "Missing update feed");
  for (const arch of Object.values(windowsArchitectures)) {
    requireValue(uploaded(`SubtitleTranslator_${feed.version}_${arch}_portable.exe`), "Missing portable executable: " + arch);
  }
  for (const key of requiredPlatforms) {
    requireValue(Object.hasOwn(feed.platforms ?? {}, key), "Missing updater platform: " + key);
  }
  for (const [platform, entry] of Object.entries(feed.platforms)) {
    const match = /^(windows|darwin|linux)-(x86_64|aarch64)(?:-(nsis|msi|app|appimage|deb|rpm))?$/.exec(platform);
    requireValue(match, "Unexpected updater platform: " + platform);
    const url = new URL(entry.url);
    requireValue(url.protocol === "https:" && !url.port && !url.username && !url.password &&
      !url.search && !url.hash, "Invalid updater URL: " + platform);
    // tauri-action v1 uses the release asset API (not the browser download URL).
    // Resolve only an ID belonging to this exact draft, then validate its filename.
    const apiPrefix = "/repos/" + repo + "/releases/assets/";
    const browserPrefix = "/" + repo + "/releases/download/" + tag + "/";
    let name;
    if (url.hostname === "api.github.com" && url.pathname.toLowerCase().startsWith(apiPrefix.toLowerCase())) {
      const id = url.pathname.slice(apiPrefix.length);
      const matches = release.assets.filter(asset => String(asset.id) === id);
      requireValue(/^\d+$/.test(id) && matches.length === 1, "Asset ID does not belong to this draft: " + platform);
      name = matches[0].name;
    } else {
      requireValue(url.hostname === "github.com" &&
        url.pathname.toLowerCase().startsWith(browserPrefix.toLowerCase()),
        "Updater URL points away from this release: " + platform);
      name = decodeURIComponent(url.pathname.slice(browserPrefix.length));
    }
    const types = bundles[match[1]];
    const type = match[3] ?? types.default;
    requireValue(!/[\\/]/.test(name) && types[type]?.test(name), "Updater installer type mismatch: " + platform);
    const arm = /(^|[-_.])(arm64|aarch64)([-_.]|$)/i.test(name);
    const x64 = /(^|[-_.])(amd64|x64|x86_64)([-_.]|$)/i.test(name);
    requireValue(arm !== x64 && arm === (match[2] === "aarch64"), "Updater architecture mismatch: " + platform);
    requireValue(uploaded(name) && uploaded(name + ".sig") &&
      typeof entry.signature === "string" && entry.signature.trim(),
      "Missing signed update assets: " + platform);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const readJson = file => JSON.parse(readFileSync(file, "utf8"));
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "draft") {
    console.log(selectDraft(readJson(args[0]).flat(), args[1]));
  } else if (mode === "verify") {
    const [releaseFile, feedFile, tag, repo] = args;
    verifyUpdaterFeed(readJson(releaseFile), readJson(feedFile), { tag, repo });
    console.log("Verified required updater platforms, signed assets, portable executables and exact draft");
  } else throw new Error("Unknown verification mode");
}
