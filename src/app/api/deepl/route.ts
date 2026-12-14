import { NextRequest, NextResponse } from "next/server";
import * as deepl from "deepl-node";

interface TranslationRequest {
  text: string;
  source_lang?: string;
  target_lang: string;
  authKey: string;
  tag_handling?: "html" | "xml";
}

// DeepL 弃用了无地区的 en/pt,默认补成 en-US / pt-BR 兼容老客户端。
const TARGET_LANG_MAPPING: Record<string, string> = {
  en: "en-US",
  pt: "pt-BR",
};

// No SDK-level retries. deepl-node's HttpClient treats `maxRetries` as
// retries AFTER the first attempt, for transient faults only (429/5xx/
// network), and `minTimeout` as a per-attempt timeout FLOOR
// (dist/client.js: timeout = max(minTimeout, backoff); dist/types.d.ts
// HttpClientOptions, default 10000ms). The previous {maxRetries: 5,
// minTimeout: 60000} stacked up to 6 attempts of >=60s each UNDER the
// browser client's own pRetry (retry.ts getRetryConfig, default 3 retries
// plus the shared rateLimitGate) — i.e. up to ~24 upstream calls and tens
// of minutes per chunk before a failure surfaced. The browser client owns
// retry policy (it sees per-line state and 429/Retry-After; the SDK does
// not), so the route makes a single attempt with the library-default 10s
// timeout floor. The fault-class -> status mapping below still applies
// per attempt.
const options = { maxRetries: 0, minTimeout: 10000 };

// Request-body ceiling, enforced while reading (see readBodyCapped).
// Legitimate callers (services/traditional.ts `deepl`, reached only via
// PROXY_ENDPOINTS.deepl) send one `text` chunk: the pipeline's chunk path
// caps chunks at the registry-default chunkSize of 5000 chars and the
// line-by-line path sends a single line, and the service ignores
// prompts/${fullText} entirely. 1 MiB is >100x the default chunk even
// counting multi-byte UTF-8 and JSON escaping — ample room for a user who
// raises chunkSize far above default — while a hostile POST can no longer
// force unbounded request buffering. 413 is the right rejection: it is
// non-retryable client-side (retry.ts isRetryableError retries only
// 5xx/429/408/425) and has a localized hint (errorUtils
// STATUS_HINT_KEYS -> errorHint413), so an oversize chunk fails fast
// instead of re-sending identically.
const MAX_REQUEST_BODY_BYTES = 1_048_576;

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

  // `null` is a legal JSON document and `Request.json()` hands it straight
  // back, so destructuring below threw a TypeError that the catch reported as
  // 500 — same retry-storm the unparsable-body case above guards against, and
  // it leaked the internal TypeError text to the caller. Numbers, strings and
  // arrays are equally unusable as a request body.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }
  const body = parsed as TranslationRequest;

  try {
    const { text, source_lang, target_lang: rawTargetLang, authKey, tag_handling } = body;

    if (typeof text !== "string" || !text || typeof rawTargetLang !== "string" || !rawTargetLang) {
      return NextResponse.json({ error: "Missing or invalid parameters: text and target_lang must be non-empty strings" }, { status: 400 });
    }
    if (typeof authKey !== "string" || !authKey) {
      return NextResponse.json({ error: "Missing or invalid parameter: authKey must be a non-empty string" }, { status: 400 });
    }

    const target_lang = TARGET_LANG_MAPPING[rawTargetLang] || rawTargetLang;
    // No AbortSignal wiring: deepl-node exposes no per-call signal or
    // timeout override (TranslatorOptions/HttpClientOptions and
    // TranslateTextOptions have no signal field, and the SDK's axios
    // config never sets one — verified in the installed dist/types.d.ts
    // and dist/client.js), so a browser-side cancel cannot interrupt an
    // in-flight DeepL call from here; wrapper hacks (e.g. proxying via a
    // local relay just to gain a signal) are not worth it. Exposure is
    // bounded instead by the single-attempt, 10s-floor options above:
    // worst case an abandoned call runs to its timeout.
    const translator = new deepl.Translator(authKey, options);

    const result = await translator.translateText(
      text,
      (source_lang as deepl.SourceLanguageCode) || null, // null = auto-detect
      target_lang as deepl.TargetLanguageCode,
      tag_handling ? { tagHandling: tag_handling } : undefined,
    );

    // translateText's return type is `T extends string ? TextResult : TextResult[]`
    // — the array overload only fires for array input, which the string-type gate
    // above rejects. So `result` is always a single TextResult here.
    return NextResponse.json({
      translations: [
        {
          detected_source_language: result.detectedSourceLang,
          text: result.text,
        },
      ],
    });
  } catch (error: unknown) {
    console.error("DeepL translation error:", error);

    // The deepl-node SDK signals fault class via the thrown error type rather
    // than an HTTP status field (see translator.ts#checkStatusCode). Map each
    // class to the status DeepL itself returned so the browser client's
    // isRetryableError treats client-class faults (auth/quota/bad-request) as
    // fast-fail instead of retrying them 3× as if they were 5xx.
    if (error instanceof deepl.DeepLError) {
      // Unsupported / deprecated language code — actionable client error.
      if (error.message.includes("is deprecated") || error.message.includes("not supported")) {
        return NextResponse.json(
          {
            error: `DeepL API error: ${error.message}`,
            suggestion: "Please update your language code — e.g. use 'en-US'/'en-GB' instead of 'en', or 'pt-BR'/'pt-PT' instead of 'pt'. / 请更新您的语言代码。例如，使用'en-US'或'en-GB'代替'en'，使用'pt-BR'或'pt-PT'代替'pt'。",
          },
          { status: 400 },
        );
      }

      let status = 500;
      if (error instanceof deepl.AuthorizationError) {
        status = 403; // invalid auth key
      } else if (error instanceof deepl.QuotaExceededError) {
        status = 456; // billing quota exhausted
      } else if (error instanceof deepl.TooManyRequestsError) {
        status = 429; // rate limited
      } else if (error instanceof deepl.ArgumentError) {
        status = 400; // bad client input
      } else if (error instanceof deepl.ConnectionError) {
        status = 502; // upstream/network failure reaching DeepL
      } else if (error.message.includes("Bad request") || error.message.includes("Not found")) {
        // Plain DeepLError text from 400/404 — still client-class.
        status = error.message.includes("Not found") ? 404 : 400;
      }
      // else: service-unavailable / unexpected status → genuine 5xx → 500

      return NextResponse.json({ error: `DeepL API error: ${error.message}` }, { status });
    }

    let errorMessage = "An unknown error occurred";
    if (error instanceof Error) {
      errorMessage = error.message;
    } else if (typeof error === "string") {
      errorMessage = error;
    }

    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
