import {
  parse,
  TYPE,
  type MessageFormatElement,
  type PluralElement,
  type SelectElement,
  type TagElement,
} from "@formatjs/icu-messageformat-parser";

export type JsonPlaceholderMode = "auto" | "i18next" | "off";

const ICU_PARSE_OPTIONS = { ignoreTag: true, shouldParseSkeletons: false };
const I18NEXT_TOKEN = /\{\{(-)?(?!\{-)([^}\r\n]+)\}\}/g;
const I18NEXT_TOKEN_AT = new RegExp(I18NEXT_TOKEN.source, "y");
const I18NEXT_ARG_PREFIX = "__i18n_";
const QUOTED_ICU_AT = /''|'[{}<>#](?:[^']|'')*'?/y;
const ICU_FRAGMENT = /(?<!\{)\{[^{}\r\n]+\}(?!\})/g;
// An ellipsis in place of all branches is documentation shorthand.
const ICU_CHOICE = /\{\s*[^\p{Pattern_Syntax}\p{Pattern_White_Space}]+\s*,\s*(?:plural|selectordinal|select)\s*,(?!\s*(?:\.\.\.|…)\s*\})/u;
const ICU_CHOICE_AT = new RegExp(ICU_CHOICE.source, "uy");
const ICU_ARGUMENT_AT = /\{\s*[^\p{Pattern_Syntax}\p{Pattern_White_Space}]+\s*(?:\}|,\s*(?:number|date|time)\s*(\}|,))/uy;
const LITERAL_BRACES_AT = /\{[^{}]*\}/y;

const sameSignature = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

function parseIcu(message: string): MessageFormatElement[] | undefined {
  try {
    return parse(message, ICU_PARSE_OPTIONS);
  } catch {
    return undefined;
  }
}

function normalizeFormatter(formatter: string): string {
  return formatter.trim().replace(/\s*([,:;()])\s*/g, "$1");
}

function i18nextTokenKey(unescaped: string | undefined, body: string): string {
  const comma = body.indexOf(",");
  const variable = (comma === -1 ? body : body.slice(0, comma)).trim();
  const formatter = comma === -1 ? "" : normalizeFormatter(body.slice(comma + 1));
  return JSON.stringify(["i18next", variable, Boolean(unescaped), formatter]);
}

function encodeI18nextArg(unescaped: string | undefined, body: string): string {
  const key = i18nextTokenKey(unescaped, body);
  let hex = "";
  for (let i = 0; i < key.length; i++) hex += key.charCodeAt(i).toString(16).padStart(4, "0");
  return `{${I18NEXT_ARG_PREFIX}${hex}}`;
}

function i18nextTokens(message: string): string[] {
  const tokens: string[] = [];
  for (const match of message.matchAll(I18NEXT_TOKEN)) {
    const [, unescaped, body] = match;
    tokens.push(i18nextTokenKey(unescaped, body));
  }
  return tokens.sort();
}

const hasIcuPlaceholders = (elements: MessageFormatElement[]): boolean =>
  elements.some((el) => el.type !== TYPE.literal && el.type !== TYPE.pound);

const hasRealIcuPlaceholders = (elements: MessageFormatElement[]): boolean =>
  elements.some((el) => el.type !== TYPE.literal && el.type !== TYPE.pound && !(el.type === TYPE.argument && el.value.startsWith(I18NEXT_ARG_PREFIX)));

function icuStyleEnd(message: string, start: number): number {
  const boundaries = /[{}']/g;
  boundaries.lastIndex = start;
  let depth = 0;
  for (let match = boundaries.exec(message); match; match = boundaries.exec(message)) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}") {
      if (depth === 0) return boundaries.lastIndex;
      depth--;
    } else {
      const close = message.indexOf("'", boundaries.lastIndex);
      if (close === -1) break;
      boundaries.lastIndex = close + 1;
    }
  }
  return message.length;
}

function encodeMixedIcu(message: string): { encoded: string; hasChoice: boolean } {
  const parts: string[] = [];
  const frames: ("choice" | "branch" | "literal")[] = [];
  let hasChoice = false;
  let literalBraceDepth = 0;
  for (let index = 0; index < message.length;) {
    const char = message[index];
    if (char === "{" && frames.at(-1) === "choice") {
      // A branch opener can precede either {arg} or {{interpolation}}.
      frames.push("branch");
    } else if (char === "{") {
      I18NEXT_TOKEN_AT.lastIndex = index;
      const interpolation = I18NEXT_TOKEN_AT.exec(message);
      if (interpolation) {
        parts.push(encodeI18nextArg(interpolation[1], interpolation[2]));
        index = I18NEXT_TOKEN_AT.lastIndex;
        continue;
      }
      ICU_CHOICE_AT.lastIndex = ICU_ARGUMENT_AT.lastIndex = index;
      const choice = ICU_CHOICE_AT.exec(message);
      const argument = choice ?? ICU_ARGUMENT_AT.exec(message);
      if (argument) {
        if (choice) {
          hasChoice = true;
          frames.push("choice");
        }
        const afterHeader = index + argument[0].length;
        const end = argument[1] === "," ? icuStyleEnd(message, afterHeader) : afterHeader;
        parts.push(message.slice(index, end));
        index = end;
        continue;
      }
      if (frames.length > 0) {
        // Inside an ICU block, unquoted unrecognized `{...}` is invalid syntax,
        // not top-level prose — keep it verbatim so parseIcu rejects it.
        frames.push("literal");
        parts.push(char);
        index++;
        continue;
      }
      // Bare top-level prose braces do not belong to the ICU tree. Keep
      // scanning for well-formed placeholders after (or inside) them.
      LITERAL_BRACES_AT.lastIndex = index;
      const literal = LITERAL_BRACES_AT.exec(message);
      parts.push(" ");
      if (literal) {
        index += literal[0].length;
      } else {
        literalBraceDepth++;
        index++;
      }
      continue;
    } else if (char === "}") {
      if (frames.length > 0) {
        frames.pop();
      } else if (literalBraceDepth > 0) {
        literalBraceDepth--;
        index++;
        continue;
      }
    } else if (char === "'") {
      QUOTED_ICU_AT.lastIndex = index;
      const quoted = QUOTED_ICU_AT.exec(message);
      if (quoted) {
        for (const [, unescaped, body] of quoted[0].matchAll(I18NEXT_TOKEN)) {
          parts.push(encodeI18nextArg(unescaped, body));
        }
        parts.push(" ");
        index = QUOTED_ICU_AT.lastIndex;
        continue;
      }
    }
    parts.push(char);
    index++;
  }
  return { encoded: parts.join(""), hasChoice };
}

function pluralBranchIgnoredArgs(plural: PluralElement, inherited: ReadonlySet<string>): Set<string> {
  const ignored = new Set(inherited);
  if (plural.offset === 0) ignored.add(plural.value);
  else ignored.delete(plural.value);
  return ignored;
}

function alwaysRendersCount(elements: MessageFormatElement[], name: string, allowPound = true): boolean {
  return elements.some((el) => {
    switch (el.type) {
      case TYPE.pound:
        return allowPound;
      case TYPE.argument:
        return el.value === name;
      case TYPE.tag:
        return alwaysRendersCount(el.children, name, allowPound);
      case TYPE.select:
        return Object.values(el.options).every((opt) => alwaysRendersCount(opt.value, name, allowPound));
      case TYPE.plural:
        return Object.values(el.options).every((opt) => alwaysRendersCount(opt.value, name, el.value === name && el.offset === 0));
      default:
        return el.type !== TYPE.literal && el.value === name;
    }
  });
}

type PlaceholderBuckets = {
  tokens: string[];
  plurals: PluralElement[];
  selects: SelectElement[];
  tags: TagElement[];
};

function appendPlaceholderBuckets(
  elements: MessageFormatElement[],
  ignoredArgs: ReadonlySet<string>,
  buckets: PlaceholderBuckets,
  preservePound = false,
): void {
  for (const el of elements) {
    switch (el.type) {
      case TYPE.literal:
        break;
      case TYPE.pound:
        // When plural offset !== 0, `#` renders (n - offset) rather than `{n}`.
        if (preservePound) buckets.tokens.push("#");
        break;
      case TYPE.argument:
        if (!ignoredArgs.has(el.value)) buckets.tokens.push(`arg:${el.value}`);
        break;
      case TYPE.plural:
        buckets.plurals.push(el);
        break;
      case TYPE.select:
        buckets.selects.push(el);
        break;
      case TYPE.tag:
        buckets.tags.push(el);
        break;
      default:
        buckets.tokens.push(JSON.stringify([el.type, el.value, el.style ?? null]));
    }
  }
}

function collectPlaceholderBuckets(
  elements: MessageFormatElement[],
  ignoredArgs: ReadonlySet<string>,
  preservePound = false,
): PlaceholderBuckets {
  const buckets: PlaceholderBuckets = { tokens: [], plurals: [], selects: [], tags: [] };
  appendPlaceholderBuckets(elements, ignoredArgs, buckets, preservePound);
  return buckets;
}

function branchPlaceholderSet(
  elements: MessageFormatElement[],
  ignoredArgs: ReadonlySet<string>,
  preservePound = false,
): Set<string> {
  const out = new Set<string>();
  for (const el of elements) {
    switch (el.type) {
      case TYPE.literal:
        break;
      case TYPE.pound:
        if (preservePound) out.add("#");
        break;
      case TYPE.argument:
        if (!ignoredArgs.has(el.value)) out.add(`arg:${el.value}`);
        break;
      case TYPE.tag: {
        const inner = Array.from(branchPlaceholderSet(el.children, ignoredArgs, preservePound)).sort();
        out.add(JSON.stringify(["tag", el.value, inner]));
        break;
      }
      case TYPE.select: {
        const branches = Object.keys(el.options)
          .sort()
          .map((key) => [key, Array.from(branchPlaceholderSet(el.options[key].value, ignoredArgs, preservePound)).sort()]);
        out.add(JSON.stringify(["select", el.value, branches]));
        break;
      }
      case TYPE.plural: {
        const nestedPreservePound = el.offset !== 0;
        const nestedIgnored = pluralBranchIgnoredArgs(el, ignoredArgs);
        const branches = Object.keys(el.options)
          .sort()
          .map((key) => [key, Array.from(branchPlaceholderSet(el.options[key].value, nestedIgnored, nestedPreservePound)).sort()]);
        out.add(JSON.stringify(["plural", el.value, el.pluralType, el.offset, branches]));
        break;
      }
      default:
        out.add(JSON.stringify([el.type, el.value, el.style ?? null]));
    }
  }
  return out;
}

function pairBy<T>(left: T[], right: T[], match: (a: T, b: T) => boolean): { unpairedLeft: T[]; unpairedRight: T[] } {
  const used = new Set<number>();
  const unpairedLeft: T[] = [];
  for (const a of left) {
    const idx = right.findIndex((b, i) => !used.has(i) && match(a, b));
    if (idx === -1) unpairedLeft.push(a);
    else used.add(idx);
  }
  const unpairedRight = right.filter((_, i) => !used.has(i));
  return { unpairedLeft, unpairedRight };
}

function isPureCardinalPlural(el: PluralElement, ignoredArgs: ReadonlySet<string>): boolean {
  if (el.offset !== 0 || el.pluralType !== "cardinal") return false;
  const keys = Object.keys(el.options);
  if (keys.some((k) => k.startsWith("=")) || !el.options.other) return false;
  if (!alwaysRendersCount(el.options.other.value, el.value)) return false;
  const branchIgnored = pluralBranchIgnoredArgs(el, ignoredArgs);
  return keys.every((k) => k === "other" || sameIcuElements(el.options[k].value, el.options.other.value, branchIgnored));
}

function sameSelectElement(src: SelectElement, tgt: SelectElement, ignoredArgs: ReadonlySet<string>, preservePound: boolean): boolean {
  if (src.value !== tgt.value) return false;
  const srcKeys = Object.keys(src.options).sort();
  const tgtKeys = Object.keys(tgt.options).sort();
  if (!sameSignature(srcKeys, tgtKeys)) return false;
  return srcKeys.every((key) => sameIcuElements(src.options[key].value, tgt.options[key].value, ignoredArgs, preservePound));
}

function sameTagElement(src: TagElement, tgt: TagElement, ignoredArgs: ReadonlySet<string>, preservePound: boolean): boolean {
  return src.value === tgt.value && sameIcuElements(src.children, tgt.children, ignoredArgs, preservePound);
}

// Target languages legitimately adjust CLDR plural categories (e.g. en one/other
// vs zh other-only or ru one/few/many/other) and whether a branch uses `#` or
// `{count}`. Preserve `other`, explicit `=N` branches, offset/ordinal, `#` when
// offset != 0, and per-branch placeholders; only collapse a pure cardinal plural
// into `{count}`.
function samePluralElement(src: PluralElement, tgt: PluralElement, ignoredArgs: ReadonlySet<string>): boolean {
  if (src.value !== tgt.value || src.pluralType !== tgt.pluralType || src.offset !== tgt.offset) return false;
  const srcKeys = Object.keys(src.options);
  const tgtKeys = Object.keys(tgt.options);
  const srcExact = srcKeys.filter((k) => k.startsWith("=")).sort();
  const tgtExact = tgtKeys.filter((k) => k.startsWith("=")).sort();
  if (!sameSignature(srcExact, tgtExact)) return false;

  const preservePound = src.offset !== 0;
  const branchIgnored = pluralBranchIgnoredArgs(src, ignoredArgs);

  for (const key of srcExact) {
    if (!sameIcuElements(src.options[key].value, tgt.options[key].value, branchIgnored, preservePound)) return false;
  }

  const srcOther = src.options.other;
  const tgtOther = tgt.options.other;
  if (!srcOther || !tgtOther) return Boolean(!srcOther && !tgtOther);
  if (!sameIcuElements(srcOther.value, tgtOther.value, branchIgnored, preservePound)) return false;
  if (alwaysRendersCount(srcOther.value, src.value) && !alwaysRendersCount(tgtOther.value, tgt.value)) return false;

  const srcCldr = new Set(srcKeys.filter((k) => !k.startsWith("=") && k !== "other"));
  const tgtCldr = new Set(tgtKeys.filter((k) => !k.startsWith("=") && k !== "other"));
  const srcOtherSet = branchPlaceholderSet(srcOther.value, branchIgnored, preservePound);

  for (const key of tgtCldr) {
    if (srcCldr.has(key)) {
      if (!sameIcuElements(src.options[key].value, tgt.options[key].value, branchIgnored, preservePound)) return false;
    } else if (!sameIcuElements(srcOther.value, tgt.options[key].value, branchIgnored, preservePound)) {
      return false;
    }
  }

  for (const key of srcCldr) {
    if (!tgtCldr.has(key)) {
      for (const req of branchPlaceholderSet(src.options[key].value, branchIgnored, preservePound)) {
        if (!srcOtherSet.has(req)) return false;
      }
    }
  }

  return true;
}

function expandPurePlurals(
  unpaired: PluralElement[],
  buckets: PlaceholderBuckets,
  ignoredArgs: ReadonlySet<string>,
): boolean {
  for (const plural of unpaired) {
    if (!isPureCardinalPlural(plural, ignoredArgs)) return false;
    if (!ignoredArgs.has(plural.value)) buckets.tokens.push(`arg:${plural.value}`);
    const branchIgnored = pluralBranchIgnoredArgs(plural, ignoredArgs);
    appendPlaceholderBuckets(plural.options.other.value, branchIgnored, buckets);
  }
  return true;
}

function sameIcuElements(
  srcElements: MessageFormatElement[],
  tgtElements: MessageFormatElement[],
  ignoredArgs: ReadonlySet<string> = new Set(),
  preservePound = false,
): boolean {
  const src = collectPlaceholderBuckets(srcElements, ignoredArgs, preservePound);
  const tgt = collectPlaceholderBuckets(tgtElements, ignoredArgs, preservePound);

  while (src.plurals.length > 0 || tgt.plurals.length > 0) {
    const { unpairedLeft, unpairedRight } = pairBy(src.plurals, tgt.plurals, (a, b) => samePluralElement(a, b, ignoredArgs));
    if (unpairedLeft.length === 0 && unpairedRight.length === 0) break;
    src.plurals = [];
    tgt.plurals = [];
    if (!expandPurePlurals(unpairedLeft, src, ignoredArgs)) return false;
    if (!expandPurePlurals(unpairedRight, tgt, ignoredArgs)) return false;
  }

  if (!sameSignature(src.tokens.sort(), tgt.tokens.sort())) return false;

  const selectPairs = pairBy(src.selects, tgt.selects, (a, b) => sameSelectElement(a, b, ignoredArgs, preservePound));
  if (selectPairs.unpairedLeft.length > 0 || selectPairs.unpairedRight.length > 0) return false;

  const tagPairs = pairBy(src.tags, tgt.tags, (a, b) => sameTagElement(a, b, ignoredArgs, preservePound));
  return tagPairs.unpairedLeft.length === 0 && tagPairs.unpairedRight.length === 0;
}

function residualIcuElements(message: string, invalidChoiceError?: string): MessageFormatElement[] {
  const { encoded, hasChoice } = encodeMixedIcu(message);
  if (!encoded.includes("{")) return [];
  const parsed = parseIcu(encoded);
  if (parsed && hasIcuPlaceholders(parsed)) return parsed;
  // Falling back to individual tokens would discard a malformed source's
  // plural/select structure and allow a translation to silently remove it.
  if (!parsed && hasChoice && invalidChoiceError !== undefined) throw new Error(invalidChoiceError);
  const elements: MessageFormatElement[] = [];
  for (const [fragment] of encoded.matchAll(ICU_FRAGMENT)) {
    const inner = parseIcu(fragment);
    if (inner) elements.push(...inner);
  }
  return elements;
}

export function jsonValuePolicy(
  clean: (value: string) => string,
  errorMessage = "JSON translation changed or removed placeholders",
  mode: JsonPlaceholderMode = "auto",
  invalidIcuSourceMessage = "The source contains invalid ICU plural or select syntax. The original text was kept.",
) {
  if (mode === "off") {
    return { validate: () => {}, clean, cacheScope: "unvalidatedV1" };
  }

  const validateSource = (source: string): void => {
    if (mode === "auto" && ICU_CHOICE.test(source) && !parseIcu(source)) {
      residualIcuElements(source, invalidIcuSourceMessage);
    }
  };

  const validate = (source: string, translation: string): void => {
    if (source === translation) {
      validateSource(source);
      return;
    }
    if (!source.includes("{") && !translation.includes("{")) return;

    if (mode === "i18next") {
      if (!sameSignature(i18nextTokens(source), i18nextTokens(translation))) throw new Error(errorMessage);
      return;
    }

    const sourceIcu = parseIcu(source);
    if (sourceIcu && hasIcuPlaceholders(sourceIcu)) {
      const translatedIcu = parseIcu(translation);
      if (!translatedIcu || !sameIcuElements(sourceIcu, translatedIcu)) throw new Error(errorMessage);
      return;
    }

    const expectedResidual = sourceIcu ? [] : residualIcuElements(source, invalidIcuSourceMessage);
    if (hasRealIcuPlaceholders(expectedResidual)) {
      if (!sameIcuElements(expectedResidual, residualIcuElements(translation))) throw new Error(errorMessage);
      return;
    }

    const expectedI18next = sourceIcu ? [] : i18nextTokens(source);
    const actualI18next = i18nextTokens(translation);
    if (!sameSignature(expectedI18next, actualI18next)) throw new Error(errorMessage);

    if (expectedI18next.length === 0 && !sameIcuElements(expectedResidual, residualIcuElements(translation))) {
      throw new Error(errorMessage);
    }
  };

  return { validate, validateSource, clean, cacheScope: mode === "i18next" ? "i18nextV1" : undefined };
}
