/* Whole-program feature-reachability facts.
 *
 * A build that ships platform features (canvas, WebGL, IndexedDB, ...) as
 * optional runtime modules wants to exclude a family only when the program
 * cannot reach it. Source-text scans miss aliases and vendored helpers; this
 * answers the question over the compiled IR instead.
 *
 * Each probe names the API spellings of one family (a method, a constructor,
 * a global). The answer is three-valued:
 *
 *   "reached"  a call, construction or value reference names a probe;
 *   "dynamic"  a probe may be reached through an indirect call or a computed
 *              member key (the callee/method name, or a key that can spell
 *              the name, is still visible in the IR);
 *   "absent"   no path in the scanned files names a probe.
 *
 * Call sites in files the caller excludes (the platform runtime itself, whose
 * own internals call everything) do not count. Every function in an included
 * file is a root, so a call in an alias-created closure or a handler is seen
 * even when the compiler cannot prove it runs; a statement after one that
 * cannot complete normally is skipped (unreachableStatements).
 */
import type { IrExpr, IrModule, IrStmt } from "../ir/ir.js";
import { everyExprChild, everyStmtChild } from "../ir/traverse.js";
import { unreachableStatements } from "./may-throw.js";

/** How a build may treat one feature family. */
export type FeatureReachability = "reached" | "absent" | "dynamic";

/** One family and the API spellings that reach it. */
export interface FeatureProbe {
  family: string;
  names: readonly string[];
}

export interface FeatureReachabilityOptions {
  /** Only call sites in files this accepts count: the app and its
   * dependencies, not the platform runtime. Absent scans every file. */
  includeFile?: (file: string) => boolean;
  /** The files whose string literals may name a computed member key. A
   * generated script wrapper carries the compiler's class plumbing, whose
   * literals name every builtin class; the caller excludes those ranges and
   * keeps the user's own files here. Defaults to `includeFile`. */
  spellFile?: (file: string) => boolean;
}

/** Whether a callee/local name is a program spelling rather than the
 * compiler's class plumbing: prototype bags, class property tables and the
 * generated `%class.`/`%prototype.` locals all name every builtin class. */
function programName(name: string): boolean {
  if (name.startsWith("%%")) return true; // a program function: %%m12.Class.method
  if (!name.startsWith("%")) return true;
  // A generated local carries more than its leading marker: the prototype
  // bags and class property tables name every builtin class
  // (`%g.%prototype.data.%m12.HTMLMediaElement`).
  return name.startsWith("%g.") && name.indexOf("%", 1) === -1;
}

/** The last identifier of a qualified callee/local name: the method,
 * constructor or global a probe names. `%%m12.Document.createElement` and
 * `%g.m12.indexedDB` end in the spelling the source wrote. */
function basename(name: string): string {
  const cut = Math.max(name.lastIndexOf("."), name.lastIndexOf("/"), name.lastIndexOf("$"));
  return cut < 0 ? name : name.slice(cut + 1);
}

/** Answers every family for `mod`. */
export function featureReachability(
  mod: IrModule,
  probes: readonly FeatureProbe[],
  options: FeatureReachabilityOptions = {},
): Record<string, FeatureReachability> {
  const includeFile = options.includeFile ?? (() => true);
  const spellFile = options.spellFile ?? includeFile;
  const answers = new Map<string, FeatureReachability>();
  for (const probe of probes) answers.set(probe.family, "absent");

  const reached = (name: string, dynamic: boolean): void => {
    if (!programName(name)) return;
    const last = basename(name);
    for (const probe of probes) {
      if (!probe.names.includes(last)) continue;
      const previous = answers.get(probe.family);
      if (dynamic || previous === "dynamic") answers.set(probe.family, "dynamic");
      else answers.set(probe.family, "reached");
    }
  };

  /** Literal strings the program spells, per probe name: a computed member
   * key can be the name only if the program spells it. Collected over the
   * included files only, so the platform runtime's own strings do not count. */
  const spelled = new Set<string>();
  const collect = (expr: IrExpr): boolean => {
    if (expr.kind === "strLit") spelled.add(expr.value);
    return everyExprChild(expr, collect, stmtSpelling);
  };
  const stmtSpelling = (stmt: IrStmt): boolean => everyStmtChild(stmt, collect, stmtSpelling);
  for (const fn of mod.functions) {
    if (!spellFile(fn.loc.file)) continue;
    for (const stmt of fn.body) stmtSpelling(stmt);
  }

  const keyMayName = (key: IrExpr): void => {
    if (key.kind === "strLit") {
      const last = key.value;
      for (const probe of probes)
        if (probe.names.includes(last)) answers.set(probe.family, "reached");
      return;
    }
    // A computed key can be a probe name the program spells somewhere; the
    // type has to be able to carry a string at all.
    const kind = key.type.kind;
    if (kind !== "string" && kind !== "dyn" && kind !== "jsval" && kind !== "union") return;
    for (const probe of probes)
      if (probe.names.some((name) => spelled.has(name))) answers.set(probe.family, "dynamic");
  };

  for (const fn of mod.functions) {
    if (!includeFile(fn.loc.file)) continue;
    const dead = unreachableStatements(fn.body);
    const visitExpr = (expr: IrExpr): boolean => {
      switch (expr.kind) {
        case "call":
          reached(expr.callee, false);
          break;
        case "dynCall":
          reached(expr.calleeName, true);
          if (expr.calleeNameValue !== undefined) keyMayName(expr.calleeNameValue);
          break;
        case "dynInvoke":
          reached(expr.calleeName, true);
          reached(expr.method, true);
          if (expr.calleeNameValue !== undefined) keyMayName(expr.calleeNameValue);
          break;
        case "dynKeyGet":
          keyMayName(expr.key);
          break;
        case "varRef":
          reached(expr.localId, false);
          break;
        case "libCall":
          reached(expr.fn, false);
          break;
        default:
          break;
      }
      return everyExprChild(expr, visitExpr, visitStmt);
    };
    const visitStmt = (stmt: IrStmt): boolean =>
      dead.has(stmt) || everyStmtChild(stmt, visitExpr, visitStmt);
    for (const stmt of fn.body) visitStmt(stmt);
  }
  return Object.fromEntries(answers);
}
