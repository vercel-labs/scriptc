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
import { createRequire } from "node:module";
import type ts from "typescript5";
import type { ScrDiagnostic } from "./diagnostic.js";
import type { SrcLoc } from "../ir/ir.js";
import {
  dynamicTierDiag,
  isPerformanceCode,
  STRICT_DYNAMIC_TIER_CODE,
  strictDynamicTierDiag,
} from "./dynamic-tier.js";

const require = createRequire(import.meta.url);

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

/** The spans of the tokens whose text can hold `//` or `/*` without opening a
 * comment: string, template, and regular expression literals and JSX text,
 * sorted by offset. TypeScript's parser classifies them, since only the
 * grammar decides whether a slash opens a regular expression (after the `)`
 * of an `if`, for example, it does). The parser is loaded on first use, so a
 * strict check over files without allow comments never pays for it. */
function literalSpans(file: string, text: string): [number, number][] {
  const parser = require("typescript5") as typeof ts;
  const sourceFile = parser.createSourceFile(file, text, parser.ScriptTarget.Latest, true);
  const spans: [number, number][] = [];
  const stack: ts.Node[] = [sourceFile];
  const pushChild = (child: ts.Node): void => {
    stack.push(child);
  };
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.kind) {
      case parser.SyntaxKind.StringLiteral:
      case parser.SyntaxKind.NoSubstitutionTemplateLiteral:
      case parser.SyntaxKind.TemplateHead:
      case parser.SyntaxKind.TemplateMiddle:
      case parser.SyntaxKind.TemplateTail:
      case parser.SyntaxKind.RegularExpressionLiteral:
      case parser.SyntaxKind.JsxText:
        spans.push([node.getStart(sourceFile), node.end]);
        continue;
    }
    parser.forEachChild(node, pushChild);
  }
  return spans.sort((x, y) => x[0] - y[0]);
}

/** The `//` comment body that starts on each line of `file`. Every literal
 * span is skipped whole, so a `//` or a `/*` is read as a comment only where
 * the parser left it outside a token. Each comment belongs to the line its
 * `//` sits on. */
function scanComments(file: string, text: string): SourceComments {
  const starts = lineStarts(text);
  const bodies = new Map<number, string>();
  // A file without an allow comment allows nothing: skip the parse.
  if (!text.includes("scriptc-allow")) return { starts, bodies };
  const spans = literalSpans(file, text);
  let next = 0;
  let i = text.startsWith("#!") ? lineEnd(text, 0) : 0;
  while (i < text.length) {
    while (next < spans.length && spans[next]![1] <= i) next++;
    const span = spans[next];
    if (span !== undefined && span[0] <= i) {
      i = span[1];
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "/") {
      const end = lineEnd(text, i + 2);
      const line = lineOf(starts, i);
      if (!bodies.has(line)) bodies.set(line, text.slice(i + 2, end));
      i = end;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    i++;
  }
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
