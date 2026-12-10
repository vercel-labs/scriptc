/* Strict mode's diagnostic policy.
 *
 * Strict mode turns the findings that measure distance from optimal code
 * into errors: a conversion that copies a record (SC6001), a performance
 * hint (the SC61xx family), and any Node island use (SC8001, added by the
 * caller from its island report). A line can opt out of one code with a
 * comment on that line:
 *
 *   const payload = JSON.parse(text); // scriptc-allow SC6101
 *
 * The comment names one or more four-digit codes (commas or spaces
 * separate them). It silences only that code at that line, and only under
 * strict mode: the ordinary warning output never consults it.
 */
import type { ScrDiagnostic } from "./diagnostic.js";
import type { SrcLoc } from "../ir/ir.js";
import {
  dynamicTierDiag,
  isPerformanceCode,
  STRICT_DYNAMIC_TIER_CODE,
  strictDynamicTierDiag,
} from "./dynamic-tier.js";

/** Whether strict mode promotes `code` to an error. */
export function isStrictCode(code: string): boolean {
  // Every conversion that copies (SC6001 record copies, SC6007 island
  // copies), every performance hint (the SC61xx family, SC6107 included),
  // and any Node island use. Strict mode is strict: nothing else qualifies.
  return code === "SC6001" || code === "SC6007" || isPerformanceCode(code) || code === "SC8001";
}

/** The codes whose diagnostic aggregates per-function entries (each with its
 * own location, so a per-line allow comment can exempt one function). */
function isAggregatePerformanceCode(code: string): boolean {
  return code === "SC6101" || code === "SC6107";
}

interface SourceComments {
  /** The offset each line starts at. */
  starts: number[];
  /** The body of the first `//` comment that starts on each line. */
  bodies: Map<number, string>;
}

/** The offsets each line of `text` starts at. Line terminators are counted
 * from the text itself, never from a token scan, so a string or template that
 * continues over a line break still leaves its second line its own start. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
}

/** The 0-based line `offset` is on. */
function lineOf(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Keywords after which a slash opens a regular expression. */
const REGEX_AFTER_KEYWORD = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

/** The keywords whose parenthesized head is followed by a statement, where a
 * slash opens a regular expression: `if (ready) /x/.test(text)`. */
const CONTROL_KEYWORD = new Set(["for", "if", "while", "with"]);

/** How deep a template expression or JSX element may nest before the scan
 * stops reading the rest of the file: a pathological source must not recurse
 * without bound. */
const NESTING_LIMIT = 200;

function isNameStart(ch: string): boolean {
  return /[A-Za-z_$\u0080-\uffff]/.test(ch);
}

function isNamePart(ch: string): boolean {
  return /[A-Za-z0-9_$\u0080-\uffff]/.test(ch);
}

function isLineTerminator(ch: string): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

/** The `//` comment body that starts on each line of `file`. The scan skips
 * the tokens whose text can hold `//` or `/*` without opening a comment:
 * string, template, and regular expression literals, and JSX text. Only the
 * grammar decides whether a slash opens a regular expression, so the scan
 * follows the token before it and the `)` that closes a control statement's
 * head. Each comment belongs to the line its `//` sits on, and a line with
 * more than one keeps the first. */
function scanComments(file: string, text: string): SourceComments {
  const starts = lineStarts(text);
  const bodies = new Map<number, string>();
  // A file without an allow comment allows nothing: skip the scan.
  if (!text.includes("scriptc-allow")) return { starts, bodies };
  const n = text.length;
  const jsx = /\.(?:jsx|tsx)$/i.test(file);
  let i = text.startsWith("#!") ? lineEnd(text, 0) : 0;
  /** Whether a slash here opens a regular expression: true unless the token
   * before it can end an expression. */
  let regexAllowed = true;
  /** Whether the next `(` opens a control statement's head. */
  let controlNext = false;
  /** The control-statement marks of the open `(` groups, innermost last. */
  const controlParens: boolean[] = [];
  /** Recursive nesting of templates and JSX, and whether it ran too deep. */
  let nesting = 0;
  let over = false;

  /** Skips a quoted string, including a line continuation. */
  const string = (quote: string): void => {
    i++;
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += text[i + 1] === "\r" && text[i + 2] === "\n" ? 3 : 2;
        continue;
      }
      if (ch === quote) {
        i++;
        return;
      }
      if (isLineTerminator(ch)) return;
      i++;
    }
  };

  /** Skips a number's digits, exponent, and type suffix. */
  const number = (): void => {
    while (i < n && /[0-9A-Za-z_.]/.test(text[i]!)) i++;
  };

  /** Skips a template's text, and the expressions its `${` opens. */
  const template = (): void => {
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += text[i + 1] === "\r" && text[i + 2] === "\n" ? 3 : 2;
        continue;
      }
      if (ch === "`") {
        i++;
        regexAllowed = false;
        return;
      }
      if (ch === "$" && text[i + 1] === "{") {
        if (nesting >= NESTING_LIMIT) {
          over = true;
          i = n;
          return;
        }
        i += 2;
        nesting++;
        code(true);
        nesting--;
        regexAllowed = false;
        continue;
      }
      i++;
    }
  };

  /** Skips a regular expression literal and its flags. */
  const regex = (): void => {
    i++;
    let inClass = false;
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (isLineTerminator(ch)) break;
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) {
        i++;
        break;
      }
      i++;
    }
    while (i < n && isNamePart(text[i]!)) i++;
    regexAllowed = false;
  };

  /** Skips JSX children up to and including the closing tag. */
  const jsxChildren = (): void => {
    while (i < n) {
      const ch = text[i]!;
      if (ch === "<") {
        if (text[i + 1] === "/") {
          const end = text.indexOf(">", i);
          i = end < 0 ? n : end + 1;
          regexAllowed = false;
          return;
        }
        jsxElement();
        continue;
      }
      if (ch === "{") {
        i++;
        nesting++;
        code(true);
        nesting--;
        continue;
      }
      i++;
    }
  };

  /** Skips a JSX element or fragment from its `<`, text and children
   * included, and reports whether the text was one. */
  const jsxElement = (): boolean => {
    const start = i;
    i++;
    if (text[i] === ">") {
      i++;
      jsxChildren();
      return true;
    }
    if (!isNameStart(text[i] ?? "")) {
      i = start + 1;
      return false;
    }
    while (i < n && (isNamePart(text[i]!) || text[i] === "." || text[i] === ":" || text[i] === "-"))
      i++;
    for (;;) {
      const ch = text[i];
      if (ch === undefined) {
        i = start + 1;
        return false;
      }
      if (ch === ">") {
        i++;
        if (nesting >= NESTING_LIMIT) {
          over = true;
          i = n;
          return true;
        }
        nesting++;
        jsxChildren();
        nesting--;
        return true;
      }
      if (ch === "/" && text[i + 1] === ">") {
        i += 2;
        regexAllowed = false;
        return true;
      }
      // `<T,>(value: T) => value` and `<T extends U>(value: T) => value` are
      // type parameter lists, not tags.
      if (
        ch === "," ||
        (isNameStart(ch) && text.startsWith("extends", i) && !isNamePart(text[i + 7] ?? ""))
      ) {
        i = start + 1;
        return false;
      }
      if (ch === '"' || ch === "'") {
        i++;
        while (i < n && text[i] !== ch) i++;
        if (i < n) i++;
        continue;
      }
      if (ch === "{") {
        i++;
        nesting++;
        code(true);
        nesting--;
        continue;
      }
      i++;
    }
  };

  /** Scans code from `i`, recording each `//` comment body by line. With
   * `closeAtBrace`, returns just after the `}` that closes the level the
   * caller opened: a template's `${` or a JSX expression container. */
  const code = (closeAtBrace: boolean): void => {
    let depth = 0;
    while (i < n && !over) {
      const ch = text[i]!;
      if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v" || isLineTerminator(ch)) {
        i++;
        continue;
      }
      if (ch === "/" && text[i + 1] === "/") {
        const end = lineEnd(text, i + 2);
        const line = lineOf(starts, i);
        if (!bodies.has(line)) bodies.set(line, text.slice(i + 2, end));
        i = end;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (ch === "'" || ch === '"') {
        string(ch);
        regexAllowed = false;
        continue;
      }
      if (ch === "`") {
        i++;
        template();
        continue;
      }
      if (ch === "/" && regexAllowed) {
        regex();
        continue;
      }
      if (
        jsx &&
        ch === "<" &&
        regexAllowed &&
        (isNameStart(text[i + 1] ?? "") || text[i + 1] === ">")
      ) {
        jsxElement();
        continue;
      }
      if (isNameStart(ch)) {
        const start = i;
        while (i < n && isNamePart(text[i]!)) i++;
        const name = text.slice(start, i);
        controlNext = CONTROL_KEYWORD.has(name);
        regexAllowed = REGEX_AFTER_KEYWORD.has(name);
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
        number();
        regexAllowed = false;
        controlNext = false;
        continue;
      }
      if ((ch === "+" || ch === "-") && text[i + 1] === ch) {
        i += 2;
        regexAllowed = false;
        controlNext = false;
        continue;
      }
      if (ch === "(") {
        controlParens.push(controlNext);
        controlNext = false;
        regexAllowed = true;
        i++;
        continue;
      }
      if (ch === ")") {
        regexAllowed = controlParens.pop() ?? false;
        controlNext = false;
        i++;
        continue;
      }
      if (ch === "{") {
        depth++;
        regexAllowed = true;
        controlNext = false;
        i++;
        continue;
      }
      if (ch === "}") {
        i++;
        controlNext = false;
        if (depth === 0 && closeAtBrace) {
          regexAllowed = false;
          return;
        }
        if (depth > 0) depth--;
        regexAllowed = false;
        continue;
      }
      regexAllowed = ch !== "]";
      controlNext = false;
      i++;
    }
  };

  code(false);
  return { starts, bodies };
}

/** The offset of the first line terminator at or after `from`. */
function lineEnd(text: string, from: number): number {
  const rest = text.slice(from).search(/[\n\r\u2028\u2029]/);
  return rest < 0 ? text.length : from + rest;
}

/** The body of the `//` comment on the line at `offset`, or null. */
function commentAt(source: SourceComments, text: string, offset: number): string | null {
  const at = Math.max(0, Math.min(offset, text.length));
  return source.bodies.get(lineOf(source.starts, at)) ?? null;
}

/** The codes a comment body names. */
function codesIn(body: string | null): Set<string> {
  const codes = new Set<string>();
  if (body === null) return codes;
  for (const match of body.matchAll(/scriptc-allow\b([^\n]*)/g)) {
    for (const code of (match[1] ?? "").matchAll(/SC\d{4}/g)) codes.add(code[0]);
  }
  return codes;
}

/** The codes an allow comment on the line at `offset` names. `file` names
 * the source's language (`.tsx` parses JSX). */
export function allowedCodesAt(text: string, offset: number, file = "source.ts"): Set<string> {
  return codesIn(commentAt(scanComments(file, text), text, offset));
}

/** The strict error for a Node island the program uses. `loc` is the first
 * native import site, so a `// scriptc-allow SC8001` comment there opts the
 * island out. */
export function strictIslandError(
  loc: SrcLoc,
  names: readonly string[],
  detail?: string,
): ScrDiagnostic {
  const what = names.length === 0 ? "a package" : names.join(", ");
  return {
    code: "SC8001",
    severity: "error",
    message: `strict mode does not allow Node islands: ${what} runs in Node instead of compiling natively${detail === undefined ? "" : ` (${detail})`}`,
    loc,
    hint: "compile the package natively, mark it native, or remove the import; a // scriptc-allow SC8001 comment on this line opts the island out",
  };
}

/** Whether an allow comment for `code` sits on `loc`'s line. `scanned` keeps
 * one scan of each file for the diagnostics of a single call. */
function allows(
  code: string,
  loc: SrcLoc,
  sourceTexts: ReadonlyMap<string, string>,
  scanned: Map<string, SourceComments>,
): boolean {
  const text = sourceTexts.get(loc.file);
  if (text === undefined) return false;
  let source = scanned.get(loc.file);
  if (source === undefined) {
    source = scanComments(loc.file, text);
    scanned.set(loc.file, source);
  }
  return codesIn(commentAt(source, text, loc.start)).has(code);
}

/** The strict errors among `diagnostics`: promoted codes with no allow
 * comment on their line. SC6101 names several functions in one diagnostic,
 * so each function's own line is asked; an allow comment on one function
 * leaves the others as errors. */
export function strictErrors(
  diagnostics: readonly ScrDiagnostic[],
  sourceTexts: ReadonlyMap<string, string>,
): ScrDiagnostic[] {
  const errors: ScrDiagnostic[] = [];
  const scanned = new Map<string, SourceComments>();
  for (const diag of diagnostics) {
    if (!isStrictCode(diag.code) && diag.severity !== "error") continue;
    const aggregate = isAggregatePerformanceCode(diag.code) ? diag.dynamicTier : undefined;
    if (aggregate !== undefined) {
      // Untyped npm package code cannot be allowed line by line, and a
      // package-only aggregate has no line of its own: the fallback location
      // would let one allow comment exempt the whole finding.
      if (aggregate.entries.length === 0 && aggregate.packages.length > 0) {
        errors.push({ ...diag, severity: "error" });
        continue;
      }
      const kept = aggregate.entries.filter(
        (entry) => !allows(diag.code, entry.loc, sourceTexts, scanned),
      );
      if (kept.length < aggregate.entries.length) {
        // The finding is rebuilt without the functions a line allows. Untyped
        // npm package code cannot be allowed line by line, so a finding that
        // still names a package stays when every function is allowed.
        const first = kept[0]?.loc ?? diag.loc;
        const rebuilt =
          diag.code === STRICT_DYNAMIC_TIER_CODE
            ? strictDynamicTierDiag(kept, aggregate.packages, first)
            : dynamicTierDiag(kept, aggregate.packages, first);
        if (rebuilt !== null) {
          errors.push({ ...rebuilt, severity: "error" });
          continue;
        }
        if (aggregate.packages.length === 0) continue;
        // SC6101 names a package only beside a function; keep its own message.
        errors.push({ ...diag, severity: "error" });
        continue;
      }
    }
    if (allows(diag.code, diag.loc, sourceTexts, scanned)) continue;
    errors.push({ ...diag, severity: "error" });
  }
  return errors;
}
