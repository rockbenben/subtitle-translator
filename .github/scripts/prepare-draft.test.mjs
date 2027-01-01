import test from "node:test";
import assert from "node:assert/strict";
import { prepareDraft } from "./prepare-draft.mjs";

const draft = { id: 71, tag_name: "v3.4.0", draft: true, prerelease: false, body: "Handwritten" };
function fixture(...responses) {
  const calls = [], delays = [];
  const run = (tag = draft.tag_name) => prepareDraft({
    endpoint: "https://example.test/releases", token: "fixture", tag, notes: "New only",
    wait: async ms => delays.push(ms),
    request: async (url, options) => {
      calls.push([options.method, url.split("/releases")[1], options.body && JSON.parse(options.body)]);
      const value = responses.shift();
      assert.notEqual(value, undefined, "unexpected request");
      return typeof value === "number" ? new Response(null, {status: value}) : Response.json(value);
    },
  });
  return {calls, delays, run};
}

test("uses creation ID once even when the draft takes time to become visible", async () => {
  const {calls, delays, run} = fixture([], draft, 404, 404, draft);
  assert.equal(await run(), "71");
  assert.deepEqual(calls.map(([method, path]) => method + path),
    ["GET?per_page=100&page=1", "POST", "GET/71", "GET/71", "GET/71"]);
  assert.deepEqual(delays, [1000, 2000]);
  assert.deepEqual(calls[1][2], {tag_name: draft.tag_name, name: draft.tag_name, draft: true,
    prerelease: false, generate_release_notes: true, body: "New only"});
});

test("reuses drafts across pages without writing notes or metadata", async () => {
  const page = Array(100).fill({tag_name: "v1.0.0"});
  for (const body of ["", "Handwritten"]) {
    const {calls, run} = fixture(page, [{...draft, body}], {...draft, body: "Edited concurrently"});
    assert.equal(await run(), "71");
    assert.deepEqual(calls.map(([method, path]) => method + path),
      ["GET?per_page=100&page=1", "GET?per_page=100&page=2", "GET/71"]);
  }
  await assert.rejects(fixture([...page.slice(1), draft], [draft]).run(), /Ambiguous/);
});

test("bounds 404 retries and never retries a write or non-404 error", async () => {
  const {run, delays, calls} = fixture([], draft, 404, 404, 404, 404, 404);
  await assert.rejects(run(), /71.*5 reads/);
  assert.deepEqual(delays, [1000, 2000, 4000, 8000]);
  assert.equal(calls.filter(([method]) => method === "POST").length, 1);
  for (const sequence of [[404], [[], 503], [[], draft, 403], [[draft], 500]]) {
    await assert.rejects(fixture(...sequence).run(), /HTTP/);
  }
});

test("rejects unsafe creation responses and changed draft identity or channel", async () => {
  for (const change of [{id: 0}, {draft: false}, {tag_name: "v9.9.9"}, {prerelease: true}]) {
    await assert.rejects(fixture([], {...draft, ...change}).run(), /Invalid|Refusing/);
    await assert.rejects(fixture([draft], {...draft, ...change}).run(), /Invalid|Refusing/);
  }
  await assert.rejects(fixture([draft], {...draft, id: 72}).run(), /ID mismatch/);
  const beta = {...draft, tag_name: "v3.4.0-beta.1", prerelease: true};
  assert.equal(await fixture([], beta, beta).run(beta.tag_name), "71");
});
