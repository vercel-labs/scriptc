/* SC6101, the dynamic-tier performance warning: its text and how it prints.
 * All of the warning's wording is here. The functions it names come from
 * frontend/lowering/dynamic-tier.ts; this module only formats them, and it
 * imports nothing heavy so the CLI's routed cache hit can print a stored
 * warning without loading the compiler. */
import type { SrcLoc } from "../ir/ir.js";
import type { ScrDiagnostic } from "./diagnostic.js";

/** The code of the warning; SC61xx are performance notes, SC60xx divergences. */
export const DYNAMIC_TIER_CODE = "SC6101";

/** At most this many functions are named; the count covers all of them. */
export const DYNAMIC_TIER_SHOWN = 5;

/** Why a function counts as likely to run often. */
export type HotReason = "loop" | "called-in-loop" | "recursive";

const HOT_PHRASE: Record<HotReason, string> = {
  loop: "in a loop",
  "called-in-loop": "called in a loop",
  recursive: "recursive",
};

/** Why a function's values are untyped, as the warning words it. */
export type UntypedCause =
  | { kind: "any"; name: string }
  | { kind: "json-binding"; name: string }
  | { kind: "json" }
  | { kind: "javascript" }
  /** A class instance the program makes a dynamic value. `where` is the
   * crossing source site (`file:line`); `parameter` is the call parameter
   * that received it, when the crossing is a call argument. */
  | {
      kind: "class-crossing";
      name: string;
      className: string;
      where: string;
      /** An untyped callback checked into a signature that accepts the
       * class, rather than an instance handed to untyped code. */
      callback?: boolean;
      parameter?: { name: string; type: string };
    }
  | {
      kind: "slot";
      name: string;
      declaredType: string;
      /** The declared type this is a dynamic piece of (push-down). */
      owner?: string;
    };

export function causePhrase(cause: UntypedCause): string {
  switch (cause.kind) {
    case "any":
      return `\`${cause.name}\` is \`any\``;
    case "json-binding":
      return `\`${cause.name}\` holds an untyped \`JSON.parse\` result`;
    case "json":
      return "untyped `JSON.parse` result";
    case "javascript":
      return "untyped JavaScript file";
    case "class-crossing": {
      if (cause.callback === true)
        return `an untyped callback receiving \`${cause.className}\` values is checked at ${cause.where}`;
      if (cause.parameter === undefined)
        return `an instance of \`${cause.className}\` flows into untyped code at ${cause.where}`;
      const { type, name } = cause.parameter;
      const article = /^(any|unknown)$/.test(type) ? "an" : "a";
      const parameter = name === "" ? `\`${type}\` parameter` : `\`${type}\` parameter \`${name}\``;
      return `an instance of \`${cause.className}\` flows into ${article} ${parameter} at ${cause.where}`;
    }
    case "slot":
      return cause.owner === undefined
        ? `\`${cause.name}\` is a dynamic slot (declared \`${cause.declaredType}\`, which does not compile)`
        : `\`${cause.name}\` is a dynamic piece of \`${cause.owner}\` (declared \`${cause.declaredType}\`, which does not compile)`;
  }
}

/** The untyped source construct a dynamic operation came from, as the
 * warning names it (`for…of over unknown[]`, a property read, a call). */
export type UntypedConstruct =
  | { kind: "for-of"; type: string }
  | { kind: "for"; type: string }
  | { kind: "while"; type: string }
  | { kind: "property"; type: string }
  | { kind: "call"; type: string }
  | { kind: "object-literal" }
  | { kind: "array-literal" }
  | { kind: "operation"; type: string };

export function constructPhrase(construct: UntypedConstruct): string {
  const spelling = "type" in construct ? construct.type : "";
  const type = spelling === "" ? null : `\`${spelling}\``;
  switch (construct.kind) {
    case "for-of":
      return type === null ? "a for…of loop" : `a for…of loop over ${type}`;
    case "for":
      return type === null ? "a `for` loop" : `a \`for\` loop over ${type}`;
    case "while":
      return type === null ? "a `while` loop" : `a \`while\` loop over ${type}`;
    case "property":
      return type === null ? "a property read" : `a property read on ${type}`;
    case "call":
      return type === null ? "a call of an untyped value" : `a call of ${type}`;
    case "object-literal":
      return "an object literal with untyped values";
    case "array-literal":
      return "an array literal with untyped values";
    case "operation":
      return type === null ? "an operation on untyped values" : `an operation on ${type}`;
  }
}

/** The cause as a clause after "because"; an untyped JavaScript file reads
 * as a sentence there rather than as a noun phrase. */
function causeClause(cause: UntypedCause): string {
  return cause.kind === "javascript" ? "the file is untyped JavaScript" : causePhrase(cause);
}

/** Whether the construct's phrase already says "loop", so the hot reason
 * does not repeat it. */
function constructIsLoop(construct: UntypedConstruct): boolean {
  return construct.kind === "for-of" || construct.kind === "for" || construct.kind === "while";
}

/** One named function in the warning: its construct, its untyped value and
 * why it likely runs often (a loop construct already says "loop"). */
export function entryDetail(entry: DynamicTierEntry): string {
  const parts: string[] = [];
  if (entry.construct !== undefined) parts.push(constructPhrase(entry.construct));
  if (entry.cause === null) {
    if (entry.construct === undefined) parts.push("compiles to the dynamic tier");
  } else if (entry.construct === undefined) {
    parts.push(causePhrase(entry.cause));
  } else {
    parts.push(`because ${causeClause(entry.cause)}`);
  }
  let text = parts.join(", ");
  if (
    entry.hot !== null &&
    !(entry.hot === "loop" && entry.construct !== undefined && constructIsLoop(entry.construct))
  )
    text += `, ${HOT_PHRASE[entry.hot]}`;
  return text;
}

export interface DynamicTierEntry {
  /** Display name (`advance`, `Parser.next`). */
  name: string;
  /** `file:line`, relative to the entry's directory. */
  where: string;
  /** The function's declaration, for strict mode's per-line allow. */
  loc: SrcLoc;
  cause: UntypedCause | null;
  /** Why the function likely runs often; null for a cold function or one
   * found only for strict mode. */
  hot: HotReason | null;
  /** The untyped construct the dynamic operation came from, when the
   * function was ranked likely hot. */
  construct?: UntypedConstruct;
}

export interface DynamicTierPackageCount {
  name: string;
  functions: number;
}

/** The SC6101 diagnostic for likely-hot functions with untyped values, or
 * null when there are none. `loc` is the first function's declaration. */
export function dynamicTierDiag(
  entries: readonly DynamicTierEntry[],
  packages: readonly DynamicTierPackageCount[],
  loc: SrcLoc,
): ScrDiagnostic | null {
  const n = entries.length;
  if (n === 0) return null;
  const shown = entries.slice(0, DYNAMIC_TIER_SHOWN);
  const lines = [
    `${n} function${n === 1 ? "" : "s"} that likely run${n === 1 ? "s" : ""} often use${n === 1 ? "s" : ""} untyped values, which runs slower than typed code:`,
    ...shown.map((e) => `  ${e.name} (${e.where}): ${entryDetail(e)}`),
    ...(n > shown.length ? [`  and ${n - shown.length} more`] : []),
    ...(packages.length === 0
      ? []
      : [
          `  untyped code in npm packages: ${packages
            .map((p) => `${p.name} (${p.functions} function${p.functions === 1 ? "" : "s"})`)
            .join(", ")}`,
        ]),
  ];
  return {
    code: DYNAMIC_TIER_CODE,
    message: lines.join("\n"),
    loc,
    hint: "add types to compile these statically; see scriptc coverage --explain-dynamic",
    dynamicTier: { entries: [...entries], packages: [...packages] },
  };
}

/** SC6107, strict mode's dynamic-tier finding: EVERY function the program
 * compiles to the dynamic tier, not only the ones likely to run often, plus
 * every untyped npm package function. Strict mode fails on it; an ordinary
 * build reports only SC6101. */
export const STRICT_DYNAMIC_TIER_CODE = "SC6107";

export function strictDynamicTierDiag(
  entries: readonly DynamicTierEntry[],
  packages: readonly DynamicTierPackageCount[],
  loc: SrcLoc,
): ScrDiagnostic | null {
  const n = entries.length;
  if (n === 0 && packages.length === 0) return null;
  const shown = entries.slice(0, DYNAMIC_TIER_SHOWN);
  const lines = [
    n === 0
      ? "untyped code in npm packages compiles to the dynamic tier, which runs slower than typed code:"
      : `${n} function${n === 1 ? "" : "s"} compile${n === 1 ? "s" : ""} to the dynamic tier because ${n === 1 ? "its" : "their"} values are untyped, which runs slower than typed code:`,
    ...shown.map(
      (e) =>
        `  ${e.name} (${e.where}): ${e.cause === null ? "compiles to the dynamic tier" : causePhrase(e.cause)}`,
    ),
    ...(n > shown.length ? [`  and ${n - shown.length} more`] : []),
    ...(packages.length === 0
      ? []
      : [
          `  untyped code in npm packages: ${packages
            .map((p) => `${p.name} (${p.functions} function${p.functions === 1 ? "" : "s"})`)
            .join(", ")}`,
        ]),
  ];
  return {
    code: STRICT_DYNAMIC_TIER_CODE,
    message: lines.join("\n"),
    loc,
    hint: "add types so these functions compile statically; a // scriptc-allow SC6107 comment on a function's line opts that function out (untyped npm package code needs the package compiled or marked native)",
    dynamicTier: { entries: [...entries], packages: [...packages] },
  };
}

export function isPerformanceCode(code: string): boolean {
  return /^SC61\d{2}$/.test(code);
}

/** The one-line form of a performance warning: the count and what it
 * means, without the list of functions. The coverage report's default view
 * prints this; `coverage --explain-dynamic` prints the diagnostic's full
 * message. */
export function performanceSummary(diag: ScrDiagnostic): string {
  if (diag.code !== DYNAMIC_TIER_CODE && diag.code !== STRICT_DYNAMIC_TIER_CODE)
    return diag.message;
  const [head = diag.message] = diag.message.split("\n");
  return head.endsWith(":") ? `${head.slice(0, -1)}.` : head;
}

/** The warning as a build prints it: no source excerpt (it names several
 * functions), each named function and its untyped construct, then its
 * closing line. */
export function renderPerformanceWarnings(diags: readonly ScrDiagnostic[]): string {
  const blocks = diags.map((d) => {
    const body =
      d.code === DYNAMIC_TIER_CODE || d.code === STRICT_DYNAMIC_TIER_CODE
        ? d.message
        : performanceSummary(d);
    return `warning ${d.code}: ${body}${d.hint === undefined ? "" : `\n  hint: ${d.hint}`}`;
  });
  const closing = diags.every((d) => d.code === "SC6104")
    ? "The program compiled. Declared types that compile keep these slots static."
    : diags.every((d) => d.code === "SC6105")
      ? "The program compiled. These fields keep their elements in ordinary arrays."
      : diags.every((d) => d.code === "SC6106")
        ? "The program compiled. These calls run their chunks one after another."
        : diags.every((d) => d.code === STRICT_DYNAMIC_TIER_CODE)
          ? "The program compiled. Strict mode asks for these functions to be typed so they compile statically."
          : "The program compiled. Adding types to these functions lets scriptc compile them to faster code.";
  return `${blocks.join("\n\n")}\n\n${closing}`;
}
