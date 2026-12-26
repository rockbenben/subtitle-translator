/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("fs");
const path = require("path");
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error("Invalid package version: " + version);
const read = (name) => fs.readFileSync(path.resolve(__dirname, name), "utf8");
const write = (name, before, after) => {
  if (before === after) return;
  if (process.argv.includes("--check")) throw new Error(name + " version differs from package.json");
  fs.writeFileSync(path.resolve(__dirname, name), after, "utf8");
};
const replaceVersion = (text, pattern, label) => {
  if (!pattern.test(text)) throw new Error("Cannot find " + label + " version");
  return text.replace(pattern, (_, prefix, suffix) => prefix + version + suffix);
};
const rawConf = read("tauri.conf.json");
const conf = JSON.parse(rawConf);
const confNext = replaceVersion(rawConf, /("version"\s*:\s*")[^"]+("\s*,)/, "Tauri");
if (JSON.parse(confNext).version !== version || conf.identifier !== JSON.parse(confNext).identifier) throw new Error("Tauri version update failed");
const toml = read("Cargo.toml");
const lock = read("Cargo.lock");
const tomlNext = replaceVersion(toml, /(\[package\]\r?\nname = "app"\r?\nversion = ")[^"]+(")/, "Cargo manifest");
const lockNext = replaceVersion(lock, /(\[\[package\]\]\r?\nname = "app"\r?\nversion = ")[^"]+(")/, "Cargo lock");
write("tauri.conf.json", rawConf, confNext);
write("Cargo.toml", toml, tomlNext);
write("Cargo.lock", lock, lockNext);
console.log("Desktop version " + version + " aligned");
