import { NextRequest, NextResponse } from "next/server";

interface NvidiaRequest {
  apiKey?: string;
  messages: Array<{ role: string; content: string }>;
  model: string;
  temperature?: number;
  top_p?: number;
  chat_template_kwargs?: Record<string, unknown>;
}

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

/** The slice of the OpenAI-compatible success body this route actually touches. */
interface ChatCompletion {
  choices?: Array<{ message?: { content?: string } }>;
  [key: string]: unknown;
}

/**
 * Normalize an upstream error body into `{ error: { message, code } }`, but only
 * when the body carries no usable message of its own.
 *
 * NIM answers most failures with an RFC 7807 problem document —
 * `{"type","title","status","detail"}` — which has no `error` / `message` key at
 * all. Passed through verbatim, the browser client (formatHttpError in
 * services/shared.ts only reads `error.message` and a top-level `message`)
 * degrades to "HTTP error! status: 410" and the one actionable sentence — that
 * the model reached end of life — never reaches the user. Bodies that already
 * carry a message (OpenAI-style `{error:{message}}`, `{error:"…"}`, `{message}`)
 * are returned untouched.
 */
function normalizeUpstreamError(body: Record<string, unknown>, status: number): Record<string, unknown> {
  const nested = body.error as Record<string, unknown> | string | undefined;
  if (typeof nested === "string" && nested.trim()) return body;
  if (nested && typeof nested === "object" && typeof nested.message === "string" && nested.message.trim()) return body;
  if (typeof body.message === "string" && body.message.trim()) return body;

  const detail = typeof body.detail === "string" && body.detail.trim() ? body.detail : null;
  const title = typeof body.title === "string" && body.title.trim() ? body.title : null;
  const message = detail ?? title;
  // Nothing better to say than a verbatim passthrough — upstream gave us no text.
  if (!message) return body;
  return { ...body, error: { message, code: status } };
}

// Request-body ceiling, enforced while reading (see readBodyCapped).
// Legitimate callers (services/llm.ts `nvidia`, reached via
// PROXY_ENDPOINTS.nvidia when no direct URL is configured) send
// {apiKey?, messages[system, user], model, temperature?, top_p?,
// chat_template_kwargs?} where the user message is the prompt template
// plus one batch of lines (~contextWindow lines; nvidia default 50) —
// normally a few KB. The one legitimate way it grows large is a user
// template containing ${fullText} (utils.ts getAIModelPromptParts), which
// splices the WHOLE loaded document into every request: a whole-episode
// subtitle is on the order of 100-200KB of text (several times that in
// UTF-8 bytes for CJK source), so 2 MiB leaves an order-of-magnitude
// headroom for feature-length / ${fullText} documents while still
// bounding a hostile POST to a couple of MiB per request instead of
// unbounded buffering (prompts far beyond this would exceed upstream
// context windows anyway). 413 is the right rejection: non-retryable
// client-side (retry.ts isRetryableError retries only 5xx/429/408/425)
// and covered by a localized hint (errorUtils STATUS_HINT_KEYS ->
// errorHint413), so an oversize request fails fast instead of storming.
const MAX_REQUEST_BODY_BYTES = 2_097_152;

type CappedBody = { kind: "ok"; text: string } | { kind: "too-large" } | { kind: "read-error" };

/**
 * Read the request body under a hard byte ceiling instead of `req.json()`,
 * which buffers the whole body before parsing. A declared Content-Length
 * over the limit is rejected without reading anything; otherwise the body
 * stream is consumed chunk by chunk. While the running total is within the
 * limit chunks are stored; once it crosses the limit chunks are discarded
 * (nothing further is stored, so memory stays bounded by `limit` plus one
 * in-flight chunk) but the stream is KEPT DRAINING to end-of-body instead
 * of being cancelled on the spot, and too-large is returned only after the
 * drain completes. Cancelling while the client is still sending leaves
 * unread bytes in the socket receive buffer, and the framework closing
 * that socket with unread data sends an RST that can clobber the 413
 * response before the client reads it (observed live on chunked uploads:
 * ECONNRESET after ~6s instead of a clean 413); draining first lets the
 * oversize body finish arriving so the 413 flushes cleanly. The drain is
 * bounded to an 8 MiB allowance past the limit: past `limit + 8 MiB` the
 * reader is cancelled and too-large is returned immediately, so a client
 * that never stops sending cannot keep this handler reading past
 * limit + 8 MiB (plus at most the one chunk that crossed the ceiling). A
 * read failure during the drain still reports too-large — the request was
 * already oversize before the failure, so 413 is the truthful verdict;
 * read-error is reserved for failures before the limit was crossed.
 */
async function readBodyCapped(req: NextRequest, limit: number): Promise<CappedBody> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) return { kind: "too-large" };

  if (!req.body) {
    // No readable stream (hand-built request doubles): fall back to text().
    // Real Request/NextRequest POSTs always carry a stream, so this path
    // never buffers an unbounded wire body in production.
    const text = await req.text().catch(() => undefined);
    if (text === undefined) return { kind: "read-error" };
    return new TextEncoder().encode(text).byteLength > limit ? { kind: "too-large" } : { kind: "ok", text };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  // Set once the running total crosses `limit`; from then on chunks are
  // drained-and-discarded (see the docblock) rather than stored, and
  // too-large is reported only once the drain ends or its budget runs out.
  let tooLarge = false;
  // Drain budget ceiling: limit + 8 MiB allowance past the limit.
  const drainCeiling = limit + 8 * 1024 * 1024;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (tooLarge || total > limit) {
        tooLarge = true;
        if (total > drainCeiling) {
          await reader.cancel().catch(() => undefined);
          return { kind: "too-large" };
        }
        continue;
      }
      chunks.push(value);
    }
  } catch {
    // A failure after the limit was crossed (e.g. the client aborts inside
    // the drain) still reports too-large: the request was already oversize
    // before the failure. read-error is only for pre-crossing failures.
    return tooLarge ? { kind: "too-large" } : { kind: "read-error" };
  } finally {
    // Only the reader this call acquired: if getReader() itself threw
    // (already-locked body), reader stays undefined and another holder's
    // lock is left untouched. Runs on ok / too-large (post-drain or
    // post-budget-cancel) / read-error exits alike.
    reader?.releaseLock();
  }

  if (tooLarge) return { kind: "too-large" };

  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "ok", text: new TextDecoder().decode(buf) };
}

/**
 * Parse an upstream body, trusting it only when it is a JSON *object*.
 * Returns undefined on a parse failure (NIM serves a bare "404 page not found"
 * for a model id that isn't deployed) and also for JSON scalars — JSON.parse
 * happily turns `"404"` into the number 404, which is no more usable here.
 */
function parseJsonObject(raw: string): ChatCompletion | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as ChatCompletion;
  } catch {
    // fall through — the caller decides how to classify a non-JSON body
  }
  return undefined;
}

export async function POST(req: NextRequest) {
  const capped = await readBodyCapped(req, MAX_REQUEST_BODY_BYTES);
  if (capped.kind === "too-large") {
    return NextResponse.json({ error: "Request body too large" }, { status: 413 });
  }

  let parsed: unknown;
  try {
    if (capped.kind !== "ok") throw new Error("Request body could not be read");
    parsed = JSON.parse(capped.text);
  } catch {
    // Must not fall through to the generic 500 below — the browser client's
    // isRetryableError retries every 5xx three times, and a body that failed to
    // parse fails identically on each attempt.
    return NextResponse.json({ error: "Invalid JSON in request body" }, { status: 400 });
  }

  // `null` is a legal JSON document and `Request.json()` hands it straight back,
  // so destructuring it below threw a TypeError the catch reported as 500 —
  // a request that can never succeed landed in the retryable band, and the
  // internal TypeError text went out to the caller. Numbers, strings and arrays
  // are equally unusable as a request body.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }
  const body = parsed as NvidiaRequest;

  try {
    const { apiKey, messages, model, temperature, top_p, chat_template_kwargs } = body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: "Missing or invalid parameter: messages must be a non-empty array" }, { status: 400 });
    }
    if (typeof model !== "string" || !model) {
      return NextResponse.json({ error: "Missing or invalid parameter: model must be a non-empty string" }, { status: 400 });
    }
    if (apiKey != null && typeof apiKey !== "string") {
      return NextResponse.json({ error: "Invalid parameter: apiKey must be a string" }, { status: 400 });
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey?.trim()) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    // Build request body with optional thinking parameters
    const requestBody: Record<string, unknown> = {
      messages,
      model,
    };

    if (temperature !== undefined) requestBody.temperature = temperature;
    if (top_p !== undefined) requestBody.top_p = top_p;
    if (chat_template_kwargs !== undefined) requestBody.chat_template_kwargs = chat_template_kwargs;

    // Forward the incoming request's abort signal: when the browser gives up
    // (per-request timeout in useTranslationState, or the user cancels), Next
    // aborts req.signal and this cancels the upstream NIM call too. Without it
    // the standalone/Docker server keeps a dangling connection to NVIDIA long
    // after nobody is waiting for the answer.
    const response = await fetch(NVIDIA_API_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: req.signal,
    });

    // Get response as text first to handle non-JSON responses
    const responseText = await response.text();
    const data = parseJsonObject(responseText);

    if (!response.ok) {
      console.error("Nvidia API error (HTTP %d):", response.status, data ? JSON.stringify(data).substring(0, 500) : responseText.substring(0, 500));

      // Forward Retry-After on 429. The client's rateLimitGate is built to
      // honor it (parseRetryAfterMs in services/shared.ts → retry.ts trip()),
      // and NextResponse.json rebuilds the header set, so without this the gate
      // falls back to its own 1s→2s→…→60s guess instead of what upstream asked.
      const retryAfter = response.status === 429 ? response.headers.get("retry-after") : null;
      const headers: Record<string, string> | undefined = retryAfter ? { "Retry-After": retryAfter } : undefined;

      if (data) {
        return NextResponse.json(normalizeUpstreamError(data, response.status), { status: response.status, headers });
      }

      // A non-JSON upstream failure: NIM answers an undeployed model id with a
      // bare "404 page not found". That is a deterministic client fault — as
      // retryable 502 it made callers re-send a request that can never succeed,
      // and the old "Check your API key" wording pointed at the wrong knob when
      // the key was fine and only the model id was dead. Only genuinely
      // unattributable upstream failures stay 502.
      const isClientFault = response.status >= 400 && response.status < 500;
      return NextResponse.json(
        {
          error: {
            message: `Nvidia API returned a non-JSON error response (HTTP ${response.status}).`,
            code: response.status,
          },
          details: responseText.substring(0, 300),
        },
        { status: isClientFault ? response.status : 502, headers },
      );
    }

    // Success but not a JSON object — an edge/gateway error page, or a truncated
    // body. This is the one case that truly can't be attributed, so 502.
    if (!data) {
      console.error("Nvidia API returned non-JSON success response:", responseText.substring(0, 500));
      return NextResponse.json({ error: `Nvidia API returned an invalid response (HTTP ${response.status}).` }, { status: 502 });
    }

    // A 200 with no message content is a malformed upstream response — surface
    // it as a 502 (mirroring the non-JSON branch) instead of returning an empty
    // body the client would silently treat as a successful but blank translation.
    const message = data.choices?.[0]?.message;
    if (typeof message?.content !== "string" || !message.content.trim()) {
      console.error("Nvidia API returned 200 with no message content:", JSON.stringify(data).substring(0, 500));
      return NextResponse.json({ error: "Nvidia API returned a response with no message content." }, { status: 502 });
    }

    // MiniMax models force-output `<think>...</think>` regardless of
    // reasoning toggle — strip across the whole family (M2, M2.7, M3, …)
    // rather than pinning to one version. Other providers only emit think
    // tags when the user explicitly enables thinking, so we leave their
    // output alone to respect intent.
    // model is guaranteed string after the validation gate above
    if (model.toLowerCase().includes("minimax")) {
      message.content = message.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!message.content) {
        console.error("Nvidia API returned only a <think> block (empty after strip).");
        return NextResponse.json({ error: "Nvidia API returned a response with no message content." }, { status: 502 });
      }
    }

    return NextResponse.json(data);
  } catch (error: unknown) {
    // Client walked away (cancel button / per-request timeout) — the abort we
    // forwarded above surfaces here. Nobody is reading the response, so log
    // nothing: users cancel routinely and this would flood a self-hoster's logs.
    if (req.signal.aborted) {
      return NextResponse.json({ error: "Request aborted by client" }, { status: 499 });
    }

    console.error("Nvidia proxy error:", error);

    let errorMessage = "An unknown error occurred";
    if (error instanceof Error) {
      errorMessage = error.message;
    } else if (typeof error === "string") {
      errorMessage = error;
    }

    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
