import { NextRequest, NextResponse } from "next/server";
import * as deepl from "deepl-node";
import { readBodyCapped } from "../readBodyCapped";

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

// No SDK-level retries: deepl-node's maxRetries adds up to N retries AFTER the
// first attempt and minTimeout acts as a per-attempt timeout floor (6×60s under
// the client's pRetry would amplify to ~24 upstream calls and mask 429s from
// rateLimitGate). Keep a single attempt with the 10s SDK default timeout floor.
const options = { maxRetries: 0, minTimeout: 10000 };

// Hard ceiling on incoming proxy payload (1 MiB, >100× default 5000-char chunk).
const MAX_REQUEST_BODY_BYTES = 1_048_576;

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
    // deepl-node exposes no per-call AbortSignal; single-attempt 10s floor bounds abandoned calls.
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
