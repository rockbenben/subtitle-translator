import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

function draftId(release, tag) {
  if (release.tag_name !== tag || release.draft !== true || release.prerelease !== tag.includes("-"))
    throw new Error("Refusing a published release, wrong tag or channel");
  if (!Number.isSafeInteger(release.id) || release.id <= 0) throw new Error("Invalid draft ID");
  return String(release.id);
}

export async function prepareDraft({ endpoint, token, tag, notes, request = fetch, wait = sleep }) {
  if (!token || !/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag)) throw new Error("Missing token or invalid release tag");
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  async function api(path, body) {
    const response = await request(endpoint + path, {
      headers, method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok && !(response.status === 404 && /^\/\d+$/.test(path)))
      throw new Error("Release API " + path + ": HTTP " + response.status);
    return response;
  }

  let id;
  for (let page = 1; ; page++) {
    const releases = await (await api("?per_page=100&page=" + page)).json();
    if (!Array.isArray(releases)) throw new Error("Invalid release list");
    for (const release of releases) {
      if (release.tag_name !== tag) continue;
      if (id) throw new Error("Ambiguous release tag");
      id = draftId(release, tag);
    }
    if (releases.length < 100) break;
  }

  // Never repeat POST or depend on immediate visibility in the release list.
  if (!id) {
    const created = await api("", {
      tag_name: tag, name: tag, draft: true, prerelease: tag.includes("-"),
      generate_release_notes: true, body: notes,
    });
    id = draftId(await created.json(), tag);
  }
  for (const delay of [0, 1000, 2000, 4000, 8000]) {
    if (delay) await wait(delay);
    const response = await api("/" + id);
    if (response.status === 404) continue;
    if (draftId(await response.json(), tag) !== id) throw new Error("Draft ID mismatch");
    return id;
  }
  throw new Error("Draft " + id + " for " + tag + " still unavailable after 5 reads; check before retrying");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REF_NAME: tag, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_OUTPUT, GH_TOKEN, DRAFT_NOTES } = process.env;
  const ref = "refs/tags/" + tag;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const refs = new Map(git("ls-remote", "--exit-code", "origin", ref, ref + "^{}")
    .split(/\r?\n/).map(line => line.split("\t").reverse()));
  if ((refs.get(ref + "^{}") ?? refs.get(ref)) !== git("rev-parse", "HEAD"))
    throw new Error("Remote tag differs from the checked out commit");
  const id = await prepareDraft({
    endpoint: GITHUB_API_URL + "/repos/" + GITHUB_REPOSITORY + "/releases",
    token: GH_TOKEN, tag, notes: DRAFT_NOTES,
  });
  appendFileSync(GITHUB_OUTPUT, "release_id=" + id + "\n");
}
