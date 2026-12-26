import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { POST as deeplPOST } from "../deepl/route";
import { POST as nvidiaPOST } from "../nvidia/route";

// Behavioral tests for the two proxied API routes. Requests are real global
// `Request` objects cast to NextRequest: the handlers only touch
// headers/body/signal, all of which a plain Request provides. Sole exception:
// the F2 null-body fallback tests below use a minimal double, because a real
// Request cannot combine `body === null` with oversize `text()` (see
// makeNullBodyRequest).
//
// No DeepL success-path test: `deepl.Translator` is not mocked (that would
// mock the logic under test) and a real success needs network + a valid key.
// DeepL coverage is therefore the validation/size-gate paths below, which
// return before any Translator call. The NVIDIA success path stubs only the
// transport seam (`globalThis.fetch`) so the signal-forwarding and body
// mapping of the route itself stay under test.

const asNextRequest = (req: Request): NextRequest => req as unknown as NextRequest;

const makeRequest = (body: string, signal?: AbortSignal): NextRequest =>
  asNextRequest(
    new Request("http://localhost/api/proxy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal,
    }),
  );

// Streamed body with no Content-Length: proves the size gate caps the actual
// read instead of trusting (or only checking) a declared length.
const makeStreamRequest = (text: string): NextRequest => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  // `duplex` is required by Node's undici for stream bodies; cast because the
  // DOM lib types used by tsc do not declare it.
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as unknown as RequestInit;
  return asNextRequest(new Request("http://localhost/api/proxy", init));
};

// Streamed body carrying an explicit Content-Length header: undici retains
// the header verbatim on a stream-body Request (probe-verified), so this is a
// real Request whose declared length disagrees with its actual body — the
// lying-large-CL case the header fast path must reject before reading. The
// handler is not mocked and no request-like double is involved.
const makeRequestWithDeclaredLength = (text: string, declaredLength: number): NextRequest => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  const init = {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(declaredLength) },
    body: stream,
    duplex: "half",
  } as unknown as RequestInit;
  return asNextRequest(new Request("http://localhost/api/proxy", init));
};

// Streamed body whose read fails after one chunk: exercises the read-error
// exit of readBodyCapped (mid-read rejection -> 400), distinct from the
// already-locked getReader() throw below.
const makeErrorStreamRequest = (): NextRequest => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{}"));
      controller.error(new Error("stream failure"));
    },
  });
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as unknown as RequestInit;
  return asNextRequest(new Request("http://localhost/api/proxy", init));
};

// Pull-based chunk producer with producer-side stats, for the drain tests
// below. `pull` fires only as the consumer (undici piping the source into
// req.body, then the handler reading it) asks for more, so `produced`
// counts exactly the chunks that left this source: a handler that cancels
// at the crossing stops the count short and flips `cancelled`, while a
// handler that drains to end-of-body produces every chunk and closes
// naturally. `neverClose` models a client that never stops sending;
// `errorAfterChunks` errors the stream on the pull after that many chunks
// (pull-based, so already-enqueued chunks are delivered before the error
// reaches the handler — an enqueue-then-error start() would discard the
// queue instead).
interface TrackedStreamStats {
  produced: number;
  cancelled: boolean;
  closedNaturally: boolean;
}

const makeTrackedStreamRequest = (
  chunkBytes: number,
  totalChunks: number,
  opts: { neverClose?: boolean; errorAfterChunks?: number } = {},
): { req: NextRequest; stats: TrackedStreamStats } => {
  const stats: TrackedStreamStats = { produced: 0, cancelled: false, closedNaturally: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (opts.errorAfterChunks !== undefined && stats.produced >= opts.errorAfterChunks) {
          controller.error(new Error("stream failure after crossing"));
          return;
        }
        if (stats.produced < totalChunks) {
          controller.enqueue(new Uint8Array(chunkBytes));
          stats.produced += 1;
          return;
        }
        if (!opts.neverClose && !stats.closedNaturally) {
          stats.closedNaturally = true;
          controller.close();
        }
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 1 },
  );
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as unknown as RequestInit;
  return { req: asNextRequest(new Request("http://localhost/api/proxy", init)), stats };
};

// Minimal request-like double for the `!req.body` fallback branch ONLY.
// A real undici Request cannot reach that branch with oversize text:
// bodiless construction gives body === null AND text() === "" (probe-verified
// on Node 26.15.0), and Next 16 server requests always carry a stream body,
// so null-body + oversize-text is unattainable on the wire. The double
// therefore exposes exactly the members readBodyCapped touches on this
// branch -- headers.get("content-length"), body, text() -- and neither
// route reads req.signal before the 413 return or the validation 400s
// exercised below. Fidelity is limited to that branch by construction.
const makeNullBodyRequest = (text: string): NextRequest =>
  ({
    body: null,
    headers: { get: () => null },
    text: async () => text,
  }) as unknown as NextRequest;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("oversize bodies are rejected with 413 before parsing", () => {
  it("deepl: string body over the limit -> 413 (not the missing-authKey 400)", async () => {
    // No authKey on purpose: on the pre-fix route this parses fine and fails
    // parameter validation (400) without any network call, so a 413 assertion
    // distinguishes the size gate from every other path.
    const body = JSON.stringify({ text: "a".repeat(1_100_000), target_lang: "en-US" });
    const res = await deeplPOST(makeRequest(body));
    expect(res.status).toBe(413);
  });

  it("deepl: streamed body over the limit (no Content-Length) -> 413", async () => {
    const body = JSON.stringify({ text: "a".repeat(1_100_000), target_lang: "en-US" });
    const res = await deeplPOST(makeStreamRequest(body));
    expect(res.status).toBe(413);
  });

  it("nvidia: string body over the limit -> 413 (not the missing-model 400)", async () => {
    const body = JSON.stringify({ messages: [{ role: "user", content: "a".repeat(2_200_000) }] });
    const res = await nvidiaPOST(makeRequest(body));
    expect(res.status).toBe(413);
  });

  it("nvidia: streamed body over the limit (no Content-Length) -> 413", async () => {
    const body = JSON.stringify({ messages: [{ role: "user", content: "a".repeat(2_200_000) }] });
    const res = await nvidiaPOST(makeStreamRequest(body));
    expect(res.status).toBe(413);
  });

  it("deepl: a large-but-legitimate body under the limit is not size-rejected", async () => {
    // 100k chars is far above the pipeline's default 5000-char DeepL chunk
    // and still must reach parameter validation (400 for the missing
    // authKey), proving the gate is not over-tight.
    const body = JSON.stringify({ text: "a".repeat(100_000), target_lang: "en-US" });
    const res = await deeplPOST(makeRequest(body));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringContaining("authKey") });
  });

  it("nvidia: a whole-episode-sized ${fullText} body under the limit is not size-rejected", async () => {
    // ~500k chars stands in for a ${fullText} prompt carrying a whole
    // episode: it must reach parameter validation (400 for the missing
    // model), not the size gate.
    const body = JSON.stringify({ messages: [{ role: "user", content: "a".repeat(500_000) }] });
    const res = await nvidiaPOST(makeRequest(body));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringContaining("model") });
  });
});

describe("Content-Length fast path (declared length alone triggers 413)", () => {
  it("deepl: declared length over the limit with a tiny actual body -> 413", async () => {
    // Actual body "{}" would reach parameter validation (400) if read; a 413
    // can only come from the header-only fast path rejecting on the declared
    // length (limit + 1) without reading the body.
    const res = await deeplPOST(makeRequestWithDeclaredLength("{}", 1_048_576 + 1));
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
  });

  it("nvidia: declared length over the limit with a tiny actual body -> 413", async () => {
    const res = await nvidiaPOST(makeRequestWithDeclaredLength("{}", 2_097_152 + 1));
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
  });

  it("deepl: exactly-limit declared length and body pass the cap -> 400 (not 413)", async () => {
    // Boundary pin for both cap checks (strict `>`): a body of exactly the
    // limit, declared as exactly the limit, must reach the next validation
    // stage (400 for the missing authKey) rather than the size gate.
    const limit = 1_048_576;
    const overhead = JSON.stringify({ text: "", target_lang: "en-US" }).length;
    const body = JSON.stringify({ text: "a".repeat(limit - overhead), target_lang: "en-US" });
    expect(new TextEncoder().encode(body).byteLength).toBe(limit);
    const res = await deeplPOST(makeRequestWithDeclaredLength(body, limit));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringContaining("authKey") });
  });
});

describe("handler releases the body reader it acquired (F1)", () => {
  it("deepl: ok path (fully read, validation 400) leaves the body unlocked", async () => {
    const req = makeStreamRequest("{}");
    const res = await deeplPOST(req);
    expect(res.status).toBe(400);
    expect(req.body?.locked).toBe(false);
  });

  it("nvidia: ok path (fully read, validation 400) leaves the body unlocked", async () => {
    const req = makeStreamRequest("{}");
    const res = await nvidiaPOST(req);
    expect(res.status).toBe(400);
    expect(req.body?.locked).toBe(false);
  });

  it("deepl: too-large path (drained to end-of-body) leaves the body unlocked", async () => {
    const body = JSON.stringify({ text: "a".repeat(1_100_000), target_lang: "en-US" });
    const req = makeStreamRequest(body);
    const res = await deeplPOST(req);
    expect(res.status).toBe(413);
    expect(req.body?.locked).toBe(false);
  });

  it("nvidia: too-large path (drained to end-of-body) leaves the body unlocked", async () => {
    const body = JSON.stringify({ messages: [{ role: "user", content: "a".repeat(2_200_000) }] });
    const req = makeStreamRequest(body);
    const res = await nvidiaPOST(req);
    expect(res.status).toBe(413);
    expect(req.body?.locked).toBe(false);
  });
});

describe.each([
  ["deepl", deeplPOST, 1_048_576],
  ["nvidia", nvidiaPOST, 2_097_152],
])("oversize chunked body is drained before the 413 is returned (%s)", (_name, post, limit) => {
  it("producer keeps writing after the limit is crossed, then ends -> 413 only after every chunk was consumed", async () => {
    const chunkBytes = 64 * 1024;
    // Crossing happens at chunk limit/chunkBytes + 1; the final three
    // chunks are produced entirely after the crossing, so a handler that
    // cancels at the cap (the pre-fix behavior) would leave `produced`
    // three chunks short and cancelled=true. Asserting the full count at
    // await-resolution time pins "413 after end-of-body" from the
    // producer side — the socket-level property (no unread bytes left in
    // the receive buffer when the 413 flushes) this drain exists for.
    const totalChunks = Math.ceil(limit / chunkBytes) + 4;
    const { req, stats } = makeTrackedStreamRequest(chunkBytes, totalChunks);
    const res = await post(req);
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
    expect(stats.produced).toBe(totalChunks);
    expect(stats.closedNaturally).toBe(true);
    expect(stats.cancelled).toBe(false);
    expect(req.body?.locked).toBe(false);
  });

  it("producer that never ends -> 413 at the drain budget (limit + 8 MiB) without waiting for end-of-body", async () => {
    const chunkBytes = 256 * 1024;
    const drainCeiling = limit + 8 * 1024 * 1024;
    const { req, stats } = makeTrackedStreamRequest(chunkBytes, Number.POSITIVE_INFINITY, { neverClose: true });
    // Timeout guard: if the handler waited for a close that never comes,
    // the race rejects instead of parking the test (and the run) forever.
    let guard: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      guard = setTimeout(() => reject(new Error("handler did not return 413 at the drain budget")), 5_000);
    });
    let res: Awaited<ReturnType<typeof post>>;
    try {
      res = await Promise.race([post(req), timeout]);
    } finally {
      if (guard) clearTimeout(guard);
    }
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
    // Let the cancel propagate to the producer source before reading stats.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stats.cancelled).toBe(true);
    expect(stats.closedNaturally).toBe(false);
    // Production stopped at the budget: past the ceiling (the chunk that
    // crossed it was read) but within one pull-ahead chunk of it. Proves
    // the handler neither waited for end-of-body nor kept reading some
    // unbounded amount from a never-ending producer.
    const producedBytes = stats.produced * chunkBytes;
    expect(producedBytes).toBeGreaterThan(drainCeiling);
    expect(producedBytes).toBeLessThanOrEqual(drainCeiling + 2 * chunkBytes);
    expect(req.body?.locked).toBe(false);
  });

  it("stream error AFTER crossing the limit -> 413 (already oversize), not the read-error 400", async () => {
    const chunkBytes = 64 * 1024;
    // Error on the pull after limit/chunkBytes + 2 chunks: the crossing
    // chunk is limit/chunkBytes + 1, so the limit was crossed (and one
    // more chunk drained) before the failure. The pre-crossing read-error
    // tests above still pin 400 for failures before any crossing.
    const chunksBeforeError = Math.floor(limit / chunkBytes) + 2;
    const { req, stats } = makeTrackedStreamRequest(chunkBytes, chunksBeforeError, { errorAfterChunks: chunksBeforeError });
    const res = await post(req);
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
    expect(stats.produced).toBe(chunksBeforeError);
    expect(req.body?.locked).toBe(false);
  });
});

describe.each([
  ["deepl", deeplPOST],
  ["nvidia", nvidiaPOST],
])("mid-read stream error releases the acquired reader (%s)", (_name, post) => {
  it("stream error -> 400 Invalid JSON in request body and body unlocked", async () => {
    const req = makeErrorStreamRequest();
    const res = await post(req);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
    expect(req.body?.locked).toBe(false);
  });
});

describe("null-body fallback enforces the same byte limit (F2)", () => {
  it("deepl: fallback text over the limit -> 413", async () => {
    const res = await deeplPOST(makeNullBodyRequest("a".repeat(1_048_576 + 1)));
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
  });

  it("nvidia: fallback text over the limit -> 413", async () => {
    const res = await nvidiaPOST(makeNullBodyRequest("a".repeat(2_097_152 + 1)));
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: "Request body too large" });
  });

  it("deepl: fallback limit is UTF-8 byte length, not string length -> 413", async () => {
    // 400k CJK chars: .length (400_000) is under the 1 MiB cap but the
    // UTF-8 byte length (~1.2 MB) is over it, so only a TextEncoder byte
    // count can reject this before parsing.
    const res = await deeplPOST(makeNullBodyRequest("一".repeat(400_000)));
    expect(res.status).toBe(413);
  });

  it("nvidia: fallback limit is UTF-8 byte length, not string length -> 413", async () => {
    // 800k CJK chars: .length (800_000) is under the 2 MiB cap but the
    // UTF-8 byte length (~2.4 MB) is over it.
    const res = await nvidiaPOST(makeNullBodyRequest("一".repeat(800_000)));
    expect(res.status).toBe(413);
  });

  it("deepl: small fallback text still reaches validation -> 400", async () => {
    const res = await deeplPOST(makeNullBodyRequest("{}"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid parameters: text and target_lang must be non-empty strings",
    });
  });

  it("nvidia: small fallback text still reaches validation -> 400", async () => {
    const res = await nvidiaPOST(makeNullBodyRequest("{}"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Missing or invalid parameter: messages must be a non-empty array" });
  });
});

describe.each([
  ["deepl", deeplPOST],
  ["nvidia", nvidiaPOST],
])("already-locked body maps to the read-error 400 (%s)", (_name, post) => {
  it("locked body -> 400 Invalid JSON in request body (handler does not throw)", async () => {
    const req = makeRequest("{}");
    if (!req.body) throw new Error("test setup: Request must carry a stream body");
    // Hold the real stream's reader lock before handing the request to the
    // handler, so its getReader() throws "ReadableStream is locked" — the
    // disturbed/already-read body a framework or middleware pre-read leaves.
    const reader = req.body.getReader();
    try {
      const res = await post(req);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
      // The handler's getReader() threw before any reader was acquired, so
      // it must not have released this test's externally held lock.
      expect(req.body?.locked).toBe(true);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  });
});

describe.each([
  ["deepl", deeplPOST],
  ["nvidia", nvidiaPOST],
])("existing 400 semantics are preserved (%s)", (_name, post) => {
  it("invalid JSON -> 400 Invalid JSON in request body", async () => {
    const res = await post(makeRequest("{not json"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
  });

  it("null body -> 400 Request body must be a JSON object", async () => {
    const res = await post(makeRequest("null"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Request body must be a JSON object" });
  });

  it("array body -> 400 Request body must be a JSON object", async () => {
    const res = await post(makeRequest("[]"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Request body must be a JSON object" });
  });

  it("empty body -> 400 Invalid JSON in request body", async () => {
    const res = await post(makeRequest(""));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON in request body" });
  });
});

describe("deepl parameter validation", () => {
  it("missing text/target_lang -> 400", async () => {
    const res = await deeplPOST(makeRequest("{}"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid parameters: text and target_lang must be non-empty strings",
    });
  });

  it("missing authKey -> 400", async () => {
    const res = await deeplPOST(makeRequest(JSON.stringify({ text: "hi", target_lang: "en-US" })));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid parameter: authKey must be a non-empty string",
    });
  });
});

describe("nvidia parameter validation", () => {
  it("missing messages -> 400", async () => {
    const res = await nvidiaPOST(makeRequest(JSON.stringify({ model: "m" })));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid parameter: messages must be a non-empty array",
    });
  });

  it("missing model -> 400", async () => {
    const res = await nvidiaPOST(makeRequest(JSON.stringify({ messages: [{ role: "user", content: "hi" }] })));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Missing or invalid parameter: model must be a non-empty string",
    });
  });
});

describe("nvidia success path with stubbed transport", () => {
  it("forwards the request AbortSignal and maps the body, returning upstream content", async () => {
    const controller = new AbortController();
    const req = makeRequest(
      JSON.stringify({
        apiKey: "test-key",
        messages: [{ role: "user", content: "hello" }],
        model: "test-model",
        temperature: 0.7,
        chat_template_kwargs: { thinking: true },
      }),
      controller.signal,
    );

    let capturedUrl: unknown;
    let capturedInit: RequestInit | undefined;
    const fetchStub = vi.fn(async (url: unknown, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(JSON.stringify({ choices: [{ message: { content: "translated" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchStub);

    const res = await nvidiaPOST(req);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    expect(data.choices?.[0]?.message?.content).toBe("translated");

    expect(fetchStub).toHaveBeenCalledOnce();
    expect(capturedUrl).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    // The route hands its own req.signal to fetch verbatim.
    expect(capturedInit?.signal).toBe(req.signal);
    expect(capturedInit?.method).toBe("POST");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-key");
    expect(headers["Content-Type"]).toBe("application/json");
    const upstreamBody = JSON.parse(capturedInit?.body as string) as Record<string, unknown>;
    expect(upstreamBody).toEqual({
      messages: [{ role: "user", content: "hello" }],
      model: "test-model",
      temperature: 0.7,
    });
    expect(upstreamBody).not.toHaveProperty("apiKey");
    expect(upstreamBody).not.toHaveProperty("chat_template_kwargs");
  });

  it("forwards only a verified per-model native effort, not the old template fields", async () => {
    const fetchStub = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
      JSON.stringify({ choices: [{ message: { content: "fixture" } }] }),
      { headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchStub);
    const model = "moonshotai/kimi-k3.1-pro";
    for (const [effort, expected] of [["medium", "medium"], ["none", undefined]]) {
      const res = await nvidiaPOST(makeRequest(JSON.stringify({
        model, messages: [{ role: "user", content: "hello" }], reasoning_effort: effort,
        chat_template_kwargs: { thinking: true },
      })));
      expect(res.status).toBe(200);
      const [, init] = fetchStub.mock.calls.at(-1)!;
      const body = JSON.parse(init?.body as string);
      expect(body.reasoning_effort).toBe(expected);
      expect(body).not.toHaveProperty("chat_template_kwargs");
    }
  });

  it("client abort surfaces as 499", async () => {
    const controller = new AbortController();
    controller.abort();
    const req = makeRequest(
      JSON.stringify({ messages: [{ role: "user", content: "hello" }], model: "test-model" }),
      controller.signal,
    );

    let capturedInit: RequestInit | undefined;
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    const fetchStub = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedInit = init;
      throw abortError;
    });
    vi.stubGlobal("fetch", fetchStub);

    const res = await nvidiaPOST(req);
    expect(res.status).toBe(499);
    await expect(res.json()).resolves.toEqual({ error: "Request aborted by client" });
    expect((capturedInit?.signal as AbortSignal).aborted).toBe(true);
  });
});
