import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it("imports an SRT through the CLI and exports bilingual SRT with matching cue times", async () => {
  const directory = await mkdtemp(join(tmpdir(), "subtitle-cli-smoke-"));
  try {
    const input = join(directory, "fixture.srt");
    const stub = join(directory, "offline-transport.mjs");
    const output = join(directory, "output");
    const source = "1\n00:00:01,250 --> 00:00:04,500\nHello world\n";
    await writeFile(input, source, "utf8");
    // Install the only allowed transport before importing the real CLI.
    await writeFile(stub, [
      'import assert from "node:assert/strict";',
      "globalThis.fetch = async (url, init) => {",
      '  assert.equal(String(url), "http://127.0.0.1:9999/v1/chat/completions");',
      '  const body = JSON.parse(init.body);',
      '  assert.equal(body.model, "local-smoke");',
      '  assert.match(JSON.stringify(body.messages), /Hello world/);',
      '  return Response.json({ choices: [{ message: { content: "[TRANSLATE_0]Hola mundo[/TRANSLATE_0]" } }] });',
      "};",
    ].join("\n"), "utf8");

    await run(process.execPath, [
      "--import", "tsx", "--import", pathToFileURL(stub).href,
      "scripts/cli.ts", "-i", input, "-o", output, "-f", "en", "-t", "es",
      "-m", "llm", "--url", "http://127.0.0.1:9999/v1", "--model", "local-smoke",
      "--no-cache", "--no-relay", "--no-context", "--bilingual", "--bilingual-format", "srt", "--original-first",
    ], { cwd: fileURLToPath(new URL("../../", import.meta.url)), timeout: 15_000 });

    const translated = await readFile(join(output, "fixture.es.bilingual.srt"), "utf8");
    expect(translated.replace(/\r\n/g, "\n").trimEnd()).toBe(
      "1\n00:00:01,250 --> 00:00:04,500\nHello world\nHola mundo",
    );
    expect(await readFile(input, "utf8")).toBe(source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
