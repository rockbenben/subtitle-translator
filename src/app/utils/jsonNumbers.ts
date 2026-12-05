// Call after the entry point has validated its dialect (JSON or JSON5).
// Read complete tokens so numeric-looking keys, strings and comments are skipped.
const tokens = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|[{}\[\],:]|[^\s{}\[\],:'"/]+/g;
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const hexadecimal = /^[+-]?0[xX][0-9a-fA-F]+$/;
const nonFinite = /^[+-]?(?:Infinity|NaN)$/;

function normalizedDecimal(text: string): { representation: string; scale: number } {
  const [mantissa, exponent = "0"] = text.split(/[eE]/);
  const [whole, fraction = ""] = mantissa.replace(/^[+-]/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return { representation: "0", scale: 0 };
  const coefficient = digits.replace(/0+$/, "");
  const scale = Number(exponent) - fraction.length + digits.length - coefficient.length;
  const sign = mantissa.startsWith("-") ? "-" : "";
  return { representation: sign + coefficient + "e" + scale, scale };
}

function classifyNumber(token: string): "unsafe" | "rounded" | undefined {
  if (nonFinite.test(token)) return "unsafe";
  const hex = hexadecimal.test(token);
  if (!hex && !decimal.test(token)) return undefined;

  const magnitude = Number(hex ? token.replace(/^[+-]/, "") : token);
  const value = hex && token.startsWith("-") ? -magnitude : magnitude;
  if (!Number.isFinite(value)) return "unsafe";

  const source = hex
    ? (token.startsWith("-") ? "-" : "") + BigInt(token.replace(/^[+-]/, "")).toString()
    : token;
  const parsed = normalizedDecimal(source);
  if (value === 0 && parsed.representation !== "0") return "unsafe";
  if (parsed.representation === normalizedDecimal(String(value)).representation) return undefined;
  return parsed.scale >= 0 ? "unsafe" : "rounded";
}

export function maskInexactRecordIds(source: string, isEscapedIdKey: (key: string) => boolean): string {
  let previous = "";
  let isIdValue = false;
  let cursor = 0;
  const parts: string[] = [];
  for (const { 0: token, index } of source.matchAll(tokens)) {
    if (token.startsWith("/")) continue;
    if (isIdValue && classifyNumber(token)) {
      parts.push(source.slice(cursor, index), "null");
      cursor = index + token.length;
    }
    isIdValue = token === ":" && (
      previous === "id" || previous === '"id"' || previous === "'id'"
      || (previous.includes("\\") && isEscapedIdKey(previous))
    );
    previous = token;
  }
  return parts.length ? parts.join("") + source.slice(cursor) : source;
}

function formatLocation(source: string, index: number, token: string): string {
  const lines = source.slice(0, index).split(/\r\n|[\r\n\u2028\u2029]/);
  return lines.length + ":" + (lines[lines.length - 1].length + 1) + ": " + token;
}

export function inspectJsonNumbers(source: string): { unsafe?: string; rounded?: string } {
  let pending: { kind: "unsafe" | "rounded"; match: RegExpMatchArray } | undefined;
  let rounded: string | undefined;

  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith("/")) continue; // JSON5 comment.
    // JSON5 also allows an identifier like NaN as an unquoted object key.
    if (pending) {
      if (token !== ":") {
        if (pending.kind === "unsafe") {
          return { unsafe: formatLocation(source, pending.match.index!, pending.match[0]), rounded };
        }
        rounded ??= formatLocation(source, pending.match.index!, pending.match[0]);
      }
      pending = undefined;
    }
    const kind = classifyNumber(token);
    if (kind === "unsafe" || (kind === "rounded" && !rounded)) pending = { kind, match };
  }

  if (pending) {
    if (pending.kind === "unsafe") {
      return { unsafe: formatLocation(source, pending.match.index!, pending.match[0]), rounded };
    }
    rounded ??= formatLocation(source, pending.match.index!, pending.match[0]);
  }

  return rounded ? { rounded } : {};
}
